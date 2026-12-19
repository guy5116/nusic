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
export const IN_PERIOD = 'p.completed = 1 AND p.started_at >= @from AND p.started_at < @to';
/** Plays from imported history (data-model.md, `plays.source`). */
const IMPORTED = "sum(p.source != 'local')";
/** Groups gone songs (no track ID) by a snapshot field and their artists; songs in the library by ID. */
/** A snapshot field, read only for a gone song: the library has the rest. */
const OF_GONE = (field: string): string => `CASE WHEN p.track_id IS NULL THEN ${SNAP(field)} END`;
const GONE = (field: string): string =>
  `CASE WHEN p.track_id IS NULL THEN lower(${SNAP(field)}) || char(31) || lower(${SNAP('artists')}) END`;
/**
 * The period's plays per song, the start of the artist and album lists: one row per song, not per
 * play, before the per-song lookups. A gone song is grouped by album and artists, and its fields
 * come from its latest snapshot (max() is the only min/max aggregate).
 */
const PER_SONG = `SELECT p.track_id AS id, ${OF_GONE('album')} AS album, ${OF_GONE('artists')} AS artists,
    count(*) AS plays, ${IMPORTED} AS imported, max(p.started_at) AS last
  FROM plays p WHERE ${IN_PERIOD} GROUP BY +p.track_id, ${GONE('album')}`;
const QUARTER_MS = 900_000;

/**
 * The most played songs among the plays `where` picks, at most `limit`. With max() the only
 * min/max aggregate, SQLite takes bare columns from the latest play, so a gone song shows its
 * latest snapshot.
 */
export const topTracksSql = (where: string, limit: number): string =>
  `SELECT g.id, coalesce(t.title, g.title, '') AS name,
     CASE WHEN t.id IS NULL THEN g.artists ELSE ${CREDITS} END AS sub, g.plays, g.imported
   FROM (SELECT p.track_id AS id, ${OF_GONE('title')} AS title, ${OF_GONE('artists')} AS artists,
       count(*) AS plays, ${IMPORTED} AS imported, max(p.started_at) AS last
     FROM plays p WHERE ${where}
     GROUP BY +p.track_id, ${GONE('title')}
     ORDER BY plays DESC, last DESC LIMIT ${String(limit)}) g
   LEFT JOIN tracks t ON t.id = g.id
   ORDER BY g.plays DESC, g.last DESC`;

/**
 * The most played artists from `@from` up to `@to`, at most `limit` (-1: all). A song counts for
 * its first credited artist; a gone song for the first name in its snapshot (credits joined with
 * ", ", as CREDITS writes them). Artist names are unique once normalized, so a gone song's artist
 * joins the library artist of the same name.
 * ponytail: a gone song by an artist whose name holds ", " counts under the part before it.
 */
export const topArtistsSql = (limit: number): string =>
  `SELECT max(id) AS id, coalesce(max(lib), max(name)) AS name, NULL AS sub,
     sum(plays) AS plays, sum(imported) AS imported
   FROM (SELECT a.id, a.name AS lib, coalesce(a.name, CASE WHEN instr(g.artists, ', ') > 0
         THEN substr(g.artists, 1, instr(g.artists, ', ') - 1) ELSE g.artists END) AS name,
       g.plays, g.imported, g.last
     FROM (${PER_SONG}) g LEFT JOIN artists a ON a.id = (SELECT ta.artist_id
       FROM track_artists ta WHERE ta.track_id = g.id AND ta.role != 'remixer'
       ORDER BY ta.position LIMIT 1))
   WHERE coalesce(name, '') != ''
   GROUP BY lower(name)
   ORDER BY plays DESC, max(last) DESC LIMIT ${String(limit)}`;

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

// Runs on the database worker, never on main (db/reader.ts, ADR-465).
// ponytail: all time takes ≈ 430 ms at 100k plays and ≈ 2.2 s at 500k (50k songs), which the page
// waits for; aggregate per song once (a table kept by main's writes) if that wait bites.
export function createStats(db: Database.Database): {
  get(period: StatsPeriod, now: number): Stats;
  /** Plays, listening time and the top songs and artists from `from` up to `to` (Rewind's year). */
  range(
    from: number,
    to: number,
  ): Pick<Stats, 'plays' | 'imported' | 'listenedMs' | 'tracks' | 'artists'>;
} {
  const summary = db.prepare(
    `SELECT count(*) FILTER (WHERE p.completed = 1) AS plays,
       count(*) FILTER (WHERE p.completed = 1 AND p.source != 'local') AS imported,
       coalesce(sum(p.ms_listened), 0) AS listenedMs
     FROM plays p WHERE p.started_at >= @from AND p.started_at < @to`,
  );
  // Plays per quarter hour, made local in JS: every UTC offset is a whole number of quarter
  // hours, and SQLite's 'localtime' on each row costs several times more (ADR-306).
  const quarters = db.prepare(
    `SELECT p.started_at / ${String(QUARTER_MS)} AS q, sum(p.started_at >= @from) AS n
     FROM plays p WHERE p.completed = 1 GROUP BY q ORDER BY q`,
  );
  const tracks = db.prepare(topTracksSql(IN_PERIOD, TOP_MAX));
  const artists = db.prepare(topArtistsSql(TOP_MAX));
  const albums = db.prepare(
    `SELECT max(al.id) AS id, coalesce(al.title, g.album) AS name,
       CASE WHEN max(al.id) IS NULL THEN g.artists ELSE max(r.name) END AS sub,
       sum(g.plays) AS plays, sum(g.imported) AS imported
     FROM (${PER_SONG}) g LEFT JOIN tracks t ON t.id = g.id
       LEFT JOIN albums al ON al.id = t.album_id
       LEFT JOIN artists r ON r.id = al.album_artist_id
     WHERE coalesce(al.title, g.album, '') != ''
     GROUP BY coalesce(CAST(al.id AS TEXT),
       'x' || lower(g.album) || char(31) || lower(g.artists))
     ORDER BY plays DESC, max(g.last) DESC LIMIT ${String(TOP_MAX)}`,
  );

  return {
    get(period, now) {
      const span = PERIOD_DAYS[period];
      // `to` has no end: a play dated after now (a clock set back) still counts, as it always has.
      const from = { from: span === null ? 0 : now - span * DAY_MS, to: Number.MAX_SAFE_INTEGER };
      const sum = summary.get(from) as { plays: number; imported: number; listenedMs: number };
      const grid = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
      const days: string[] = [];
      for (const { q, n } of quarters.all(from) as { q: number; n: number }[]) {
        const at = new Date(q * QUARTER_MS);
        const day = localDay(at.getTime());
        if (days.at(-1) !== day) days.push(day);
        const row = grid[at.getDay()];
        if (row && n) row[at.getHours()] = (row[at.getHours()] ?? 0) + n;
      }
      return {
        period,
        ...sum,
        streak: streaks(days, localDay(now)),
        hours: grid,
        tracks: tracks.all(from) as TopRow[],
        artists: artists.all(from) as TopRow[],
        albums: albums.all(from) as TopRow[],
      };
    },
    range(from, to) {
      const at = { from, to };
      const sum = summary.get(at) as { plays: number; imported: number; listenedMs: number };
      return {
        ...sum,
        tracks: tracks.all(at) as TopRow[],
        artists: artists.all(at) as TopRow[],
      };
    },
  };
}
