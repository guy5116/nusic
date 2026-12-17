// The listening dashboard (phase-4 §4.9, ADR-306), from the local `plays` table only. A play is a
// listen that counted (`completed`, ADR-260); listening time counts every listen. Songs still in
// the library are grouped by ID and shown as the library has them now; history whose song is gone
// (or was imported and never matched) is grouped by its snapshot. Days and hours are local time.
import type Database from 'better-sqlite3';
import {
  PERIOD_DAYS,
  TOP_MAX,
  type Stats,
  type StatsPeriod,
  type TopRow,
} from '../../shared/stats';
import { CREDITS } from './browse';

const DAY_MS = 86_400_000;
const SNAP = (field: string): string => `json_extract(p.track_snapshot_json, '$.${field}')`;
const IN_PERIOD = 'p.completed = 1 AND p.started_at >= @from';
/** Plays from imported history (data-model.md, `plays.source`). */
const IMPORTED = "sum(p.source != 'local')";
const LOCAL_DAY = "date(p.started_at / 1000, 'unixepoch', 'localtime')";

/** `YYYY-MM-DD` as a day number, for counting days between dates. */
const dayNumber = (d: string): number =>
  Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / DAY_MS;

/** Today's local date as SQLite's `date(…, 'localtime')` writes it. */
function localDay(now: number): string {
  const d = new Date(now);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The longest run of consecutive days, and the run ending today or yesterday. */
export function streaks(days: readonly string[], today: string): Stats['streak'] {
  let longest = 0;
  let run = 0;
  let prev = Number.NaN;
  for (const d of days) {
    const n = dayNumber(d);
    run = n === prev + 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
    prev = n;
  }
  const gap = dayNumber(today) - prev;
  return { current: gap === 0 || gap === 1 ? run : 0, longest };
}

export function createStats(db: Database.Database): {
  get(period: StatsPeriod, now: number): Stats;
} {
  const summary = db.prepare(
    `SELECT count(*) FILTER (WHERE p.completed = 1) AS plays,
       count(*) FILTER (WHERE p.completed = 1 AND p.source != 'local') AS imported,
       coalesce(sum(p.ms_listened), 0) AS listenedMs
     FROM plays p WHERE p.started_at >= @from`,
  );
  const days = db
    .prepare(`SELECT DISTINCT ${LOCAL_DAY} AS d FROM plays p WHERE p.completed = 1 ORDER BY d`)
    .pluck();
  const hours = db.prepare(
    `SELECT CAST(strftime('%w', p.started_at / 1000, 'unixepoch', 'localtime') AS INTEGER) AS d,
       CAST(strftime('%H', p.started_at / 1000, 'unixepoch', 'localtime') AS INTEGER) AS h,
       count(*) AS n
     FROM plays p WHERE ${IN_PERIOD} GROUP BY d, h`,
  );
  // With max() the only min/max aggregate, SQLite takes bare columns from the latest play, so a
  // gone song shows its latest snapshot.
  const tracks = db.prepare(
    `SELECT g.id, coalesce(t.title, g.title, '') AS name,
       CASE WHEN t.id IS NULL THEN g.artists ELSE ${CREDITS} END AS sub, g.plays, g.imported
     FROM (SELECT p.track_id AS id, ${SNAP('title')} AS title, ${SNAP('artists')} AS artists,
         count(*) AS plays, ${IMPORTED} AS imported, max(p.started_at) AS last
       FROM plays p WHERE ${IN_PERIOD}
       GROUP BY coalesce(p.track_id,
         'x' || lower(${SNAP('title')}) || char(31) || lower(${SNAP('artists')}))
       ORDER BY plays DESC, last DESC LIMIT ${String(TOP_MAX)}) g
     LEFT JOIN tracks t ON t.id = g.id
     ORDER BY g.plays DESC, g.last DESC`,
  );
  // A song counts for its first credited artist; artist names are unique once normalized, so a
  // gone song's snapshot joins the library artist of the same name.
  const artists = db.prepare(
    `SELECT max(a.id) AS id, coalesce(a.name, ${SNAP('artists')}) AS name, NULL AS sub,
       count(*) AS plays, ${IMPORTED} AS imported
     FROM plays p LEFT JOIN artists a ON a.id = (SELECT ta.artist_id FROM track_artists ta
       WHERE ta.track_id = p.track_id AND ta.role != 'remixer' ORDER BY ta.position LIMIT 1)
     WHERE ${IN_PERIOD} AND coalesce(a.name, ${SNAP('artists')}, '') != ''
     GROUP BY lower(coalesce(a.name, ${SNAP('artists')}))
     ORDER BY plays DESC, max(p.started_at) DESC LIMIT ${String(TOP_MAX)}`,
  );
  const albums = db.prepare(
    `SELECT max(al.id) AS id, coalesce(al.title, ${SNAP('album')}) AS name,
       CASE WHEN max(al.id) IS NULL THEN ${SNAP('artists')} ELSE max(r.name) END AS sub,
       count(*) AS plays, ${IMPORTED} AS imported
     FROM plays p LEFT JOIN tracks t ON t.id = p.track_id
       LEFT JOIN albums al ON al.id = t.album_id
       LEFT JOIN artists r ON r.id = al.album_artist_id
     WHERE ${IN_PERIOD} AND coalesce(al.title, ${SNAP('album')}, '') != ''
     GROUP BY coalesce(CAST(al.id AS TEXT),
       'x' || lower(${SNAP('album')}) || char(31) || lower(${SNAP('artists')}))
     ORDER BY plays DESC, max(p.started_at) DESC LIMIT ${String(TOP_MAX)}`,
  );

  return {
    get(period, now) {
      const span = PERIOD_DAYS[period];
      const from = { from: span === null ? 0 : now - span * DAY_MS };
      const sum = summary.get(from) as { plays: number; imported: number; listenedMs: number };
      const grid = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
      for (const { d, h, n } of hours.all(from) as { d: number; h: number; n: number }[]) {
        const row = grid[d];
        if (row) row[h] = n;
      }
      return {
        period,
        ...sum,
        streak: streaks(days.all() as string[], localDay(now)),
        hours: grid,
        tracks: tracks.all(from) as TopRow[],
        artists: artists.all(from) as TopRow[],
        albums: albums.all(from) as TopRow[],
      };
    },
  };
}
