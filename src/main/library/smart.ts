// Smart playlists compiled to SQL (phase-4 §4.5, ADR-261). Column and operator text comes only
// from the fixed tables below; every value the user gave is a bound parameter, never part of the
// SQL string. Text compares case- and diacritic-folded, like search (ADR-061). Rules run on the
// database worker, never on main: a text rule takes about 110 ms at 50k tracks (ADR-465).
import type Database from 'better-sqlite3';
import {
  isGroup,
  RECENT_DAYS,
  SmartRulesSchema,
  type SmartGroup,
  type SmartRule,
  type SmartRules,
  type SmartSort,
} from '../../shared/smart';
import { normalize } from './text';

/** SQL function folding text as `normalize` does (registered per connection by `smartQuery`). */
const FOLD = 'nusic_fold';
const DAY = 86_400_000;

/** A scalar text column, or a set of values (`v`) any of which may match. */
const TEXT: Record<string, { col: string } | { set: string }> = {
  title: { col: `${FOLD}(t.title)` },
  album: { col: "coalesce((SELECT title_norm FROM albums WHERE id = t.album_id), '')" },
  // Credited artists, as the tables show them (remixers are not).
  artist: {
    set: `SELECT a.name_norm AS v FROM track_artists ta JOIN artists a ON a.id = ta.artist_id
      WHERE ta.track_id = t.id AND ta.role != 'remixer'`,
  },
  genre: { set: `SELECT ${FOLD}(value) AS v FROM json_each(t.genres_json)` },
};
const NUMBER: Record<string, string> = {
  year: 't.year',
  duration: '(t.duration_ms / 1000)',
  rating: 'coalesce(t.rating, 0)',
  plays: 't.play_count',
  skips: 't.skip_count',
};
const DATE: Record<string, string> = { added: 't.added_at', lastPlayed: 't.last_played_at' };
const ALBUM_ORDER = 't.album_sort, t.album_id, t.disc_no, t.track_no, t.id';
const SORT: Record<SmartSort, string> = {
  title: 't.sort_key',
  artist: 't.artist_sort',
  album: 't.album_sort',
  year: 't.year',
  duration: 't.duration_ms',
  rating: 'coalesce(t.rating, 0)',
  plays: 't.play_count',
  skips: 't.skip_count',
  added: 't.added_at',
  lastPlayed: 't.last_played_at',
  recentPlays: `(SELECT count(*) FROM plays p WHERE p.track_id = t.id AND p.completed
    AND p.started_at >= ?)`,
};

/** `%` and `_` match themselves in LIKE patterns (with `ESCAPE '\'`). */
const like = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** When `amount` units before `now` began (UTC calendar months). */
export function cutoff(now: number, amount: number, unit: 'days' | 'weeks' | 'months'): number {
  if (unit === 'days') return now - amount * DAY;
  if (unit === 'weeks') return now - amount * 7 * DAY;
  // The same day of the month, or the month's last day if it is shorter (31 March → 28 February).
  const d = new Date(now);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - amount);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.getTime();
}

export interface Compiled {
  sql: string;
  params: unknown[];
}

function rule(r: SmartRule, now: number, params: unknown[]): string {
  if (r.field === 'loved') {
    params.push(r.value ? 1 : 0);
    return 't.loved = ?';
  }
  if (typeof r.value === 'object') {
    const col = DATE[r.field] ?? 'NULL';
    params.push(cutoff(now, r.value.amount, r.value.unit));
    // Never played is "not in the last…" too.
    return r.op === 'inLast' ? `${col} >= ?` : `(${col} IS NULL OR ${col} < ?)`;
  }
  if (typeof r.value === 'number') {
    const col = NUMBER[r.field] ?? 'NULL';
    params.push(r.value);
    return {
      is: `${col} = ?`,
      isNot: `${col} IS NOT ?`,
      atLeast: `${col} >= ?`,
      atMost: `${col} <= ?`,
    }[r.op];
  }
  const text = TEXT[r.field] ?? { col: "''" };
  const v = normalize(r.value);
  // Every text contains and starts with nothing, even a song with no artist or genre.
  if (v === '' && r.op !== 'is' && r.op !== 'isNot') return r.op === 'notContains' ? '0' : '1';
  const negated = r.op === 'notContains' || r.op === 'isNot';
  let test: string;
  if (r.op === 'is' || r.op === 'isNot') {
    params.push(v);
    test = '= ?';
  } else {
    params.push(r.op === 'startsWith' ? `${like(v)}%` : `%${like(v)}%`);
    test = "LIKE ? ESCAPE '\\'";
  }
  const hit =
    'col' in text ? `${text.col} ${test}` : `EXISTS (SELECT 1 FROM (${text.set}) WHERE v ${test})`;
  return negated ? `NOT (${hit})` : hit;
}

/** Null for a group with no rules (nested empty groups included): it is left out. */
function group(g: SmartGroup, now: number, params: unknown[]): string | null {
  const parts = g.rules
    .map((r) => (isGroup(r) ? group(r, now, params) : rule(r, now, params)))
    .filter((p) => p !== null);
  return parts.length === 0 ? null : `(${parts.join(g.match === 'all' ? ' AND ' : ' OR ')})`;
}

/** The present tracks matching `rules`, in their sort order and limit: IDs, one per row. */
export function compile(rules: SmartRules, now: number): Compiled {
  const params: unknown[] = [];
  const where = group(rules, now, params) ?? '1';
  const dir = rules.sort.desc ? 'DESC' : 'ASC';
  const by = SORT[rules.sort.by];
  if (rules.sort.by === 'recentPlays') params.push(now - RECENT_DAYS * DAY);
  let sql = `SELECT t.id FROM tracks t WHERE t.missing_since IS NULL AND ${where}
    ORDER BY ${by} ${dir}, t.artist_sort, ${ALBUM_ORDER}`;
  if (rules.limit !== null) {
    sql += ' LIMIT ?';
    params.push(rules.limit);
  }
  return { sql, params };
}

const registered = new WeakSet<Database.Database>();

/** Runs compiled rules on `db`: the matching track IDs, in order. */
export function smartQuery(db: Database.Database, rules: SmartRules, now: number): number[] {
  if (!registered.has(db)) {
    db.function(FOLD, { deterministic: true }, (s: unknown) =>
      typeof s === 'string' ? normalize(s) : s,
    );
    registered.add(db);
  }
  const { sql, params } = compile(rules, now);
  return db
    .prepare(sql)
    .pluck()
    .all(...params) as number[];
}

/**
 * A smart playlist's rules (null for another kind, or none). Rules that no longer parse (written
 * by a newer version) match nothing rather than everything.
 */
export function rulesOf(db: Database.Database, playlistId: number): SmartRules | 'invalid' | null {
  const row = db
    .prepare("SELECT rules_json FROM playlists WHERE id = ? AND kind = 'smart'")
    .pluck()
    .get(playlistId) as string | null | undefined;
  if (row == null) return null;
  try {
    const r = SmartRulesSchema.safeParse(JSON.parse(row));
    return r.success ? r.data : 'invalid';
  } catch {
    return 'invalid';
  }
}

/** A smart playlist's tracks now; null when `playlistId` is not a smart playlist. */
export function smartTracks(
  db: Database.Database,
  playlistId: number,
  now: number,
): number[] | null {
  const rules = rulesOf(db, playlistId);
  if (rules === null) return null;
  return rules === 'invalid' ? [] : smartQuery(db, rules, now);
}
