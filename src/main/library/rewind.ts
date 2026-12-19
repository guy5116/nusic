// Rewind (phase-7 §7.6, ADR-514): one calendar year of the `plays` table, local and imported
// alike, counted the way the Stats page counts (ADR-306). Runs on the database worker, never on
// main (db/reader.ts, ADR-465). Years and hours are local time.
import type Database from 'better-sqlite3';
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { t } from '../../shared/i18n';
import { REWIND_CARDS, REWIND_TOP, type Rewind } from '../../shared/rewind';
import type { TopRow } from '../../shared/stats';
import { createStats, IN_PERIOD, topArtistsSql, topTracksSql } from './stats';

/** Late night: a play that starts from 23:00 to 03:59 local time (ADR-514). */
const LATE = `CAST(strftime('%H', p.started_at / 1000, 'unixepoch', 'localtime') AS INTEGER)
  IN (23, 0, 1, 2, 3)`;

/** A local calendar year, as `@from` and `@to`. */
const yearSpan = (year: number): { from: number; to: number } => ({
  from: new Date(year, 0, 1).getTime(),
  to: new Date(year + 1, 0, 1).getTime(),
});

export function createRewind(db: Database.Database): {
  /** `year`, or the newest year with plays (this year when there are none). */
  get(year: number | undefined, now: number): Rewind;
} {
  const stats = createStats(db);
  const span = db.prepare(
    'SELECT min(started_at) AS lo, max(started_at) AS hi FROM plays WHERE completed = 1',
  );
  const any = db.prepare(`SELECT EXISTS (SELECT 1 FROM plays p WHERE ${IN_PERIOD})`).pluck();
  // Every artist with a play in a span: before the year (heard already), and in it.
  const allArtists = db.prepare(topArtistsSql(-1));
  const late = db.prepare(topTracksSql(`${IN_PERIOD} AND ${LATE}`, REWIND_TOP));
  const lateCount = db
    .prepare(`SELECT count(*) FROM plays p WHERE ${IN_PERIOD} AND ${LATE}`)
    .pluck();

  function years(): number[] {
    const { lo, hi } = span.get() as { lo: number | null; hi: number | null };
    if (lo === null || hi === null) return [];
    const out: number[] = [];
    // Within YearSchema's range: an imported play with a wild date names no year here.
    const first = Math.max(new Date(lo).getFullYear(), 1970);
    for (let y = Math.min(new Date(hi).getFullYear(), 9999); y >= first; y--)
      if (any.get(yearSpan(y)) === 1) out.push(y);
    return out;
  }

  return {
    get(year, now) {
      const list = years();
      const y = year ?? list[0] ?? new Date(now).getFullYear();
      const at = yearSpan(y);
      const { plays, imported, listenedMs, artists } = stats.range(at.from, at.to);
      const heard = new Set(
        (allArtists.all({ from: 0, to: at.from }) as TopRow[]).map((a) => a.name.toLowerCase()),
      );
      const found = (allArtists.all(at) as TopRow[]).filter(
        (a) => !heard.has(a.name.toLowerCase()),
      );
      return {
        year: y,
        years: list,
        plays,
        imported,
        listenedMs,
        artists: artists.slice(0, REWIND_TOP),
        discoveries: found.slice(0, REWIND_TOP),
        newArtists: found.length,
        lateNight: late.all(at) as TopRow[],
        latePlays: lateCount.get(at) as number,
      };
    },
  };
}

/**
 * Writes an export's cards into `dir` as new files, named by `rewind.file` (`Nusic Rewind 2026 –
 * 1 Time listening.png`), never over one that is there: the set takes the first number ` (n)`
 * none of its names has (ADR-515). Returns the file names.
 */
export async function saveRewindCards(
  dir: string,
  year: number,
  cards: readonly Uint8Array[],
): Promise<string[]> {
  const taken = (name: string): Promise<boolean> =>
    stat(join(dir, name)).then(
      () => true,
      () => false,
    );
  for (let n = 1; n < 100; n++) {
    const suffix = n > 1 ? ` (${String(n)})` : '';
    const names = cards.map((_, i) => {
      const card = REWIND_CARDS[i];
      return `${t('rewind.file', { year, n: i + 1, card: card ? t(`rewind.card.${card}`) : '' })}${suffix}.png`;
    });
    if ((await Promise.all(names.map(taken))).some(Boolean)) continue;
    // `wx` all the same: a file that appeared meanwhile fails the export, never gets replaced.
    for (const [i, name] of names.entries())
      await writeFile(join(dir, name), cards[i] ?? new Uint8Array(), { flag: 'wx' });
    return names;
  }
  throw new Error('no free name for the Rewind images');
}
