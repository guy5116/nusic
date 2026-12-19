// Rewind on real SQLite (phase-7 §7.6, ADR-514): local calendar years, imported history counted,
// discoveries against every earlier year, late night by local hour; and the PNGs written new.
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';
import { APP_NAME } from '../../shared/constants';
import { openDatabase } from '../db/database';
import { createRewind, saveRewindCards } from './rewind';

const at = (y: number, m: number, d: number, h = 12, min = 0): number =>
  new Date(y, m - 1, d, h, min).getTime();
const NOW = at(2026, 12, 19);

describe('rewind', () => {
  let db: Database.Database;
  const play = (artists: string, startedAt: number, source = 'local', title = 'Song'): void => {
    db.prepare(
      `INSERT INTO plays (track_id, track_snapshot_json, started_at, ms_listened, completed,
         skipped, source) VALUES (NULL, ?, ?, 600000, 1, 0, ?)`,
    ).run(JSON.stringify({ title, artists, album: 'Album' }), startedAt, source);
  };
  const rewind = (year?: number) => createRewind(db).get(year, NOW);

  beforeEach(() => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-rewind-'));
    const opened = openDatabase({
      file: join(dir, 'library.sqlite'),
      migrationsDir: join(import.meta.dirname, '../db/migrations'),
      backupsDir: join(dir, 'backups'),
      appVersion: '0.0.1',
    });
    if (!opened.ok) throw new Error(opened.error.code);
    db = opened.value.sqlite;
  });

  it('is this year, empty, without plays', () => {
    expect(rewind()).toMatchObject({ year: 2026, years: [], plays: 0, artists: [], newArtists: 0 });
  });

  it('takes the newest year with plays, by local calendar year, imported history included', () => {
    play('Old Band', at(2024, 6, 1));
    play('Old Band', at(2025, 12, 31, 23, 59));
    play('Old Band', at(2025, 3, 1), 'import:lastfm');
    expect(rewind()).toMatchObject({ year: 2025, years: [2025, 2024], plays: 2, imported: 1 });
    expect(rewind().listenedMs).toBe(1_200_000);
    expect(rewind(2024).plays).toBe(1);
    expect(rewind(2023).plays).toBe(0);
  });

  it('finds the artists first played this year, whatever their case', () => {
    play('Old Band', at(2025, 5, 1));
    play('old band', at(2026, 2, 1));
    play('New Voice', at(2026, 2, 2));
    play('New Voice', at(2026, 2, 3));
    play('Fresh Face', at(2026, 2, 4));
    const r = rewind(2026);
    expect(r.artists.map((a) => [a.name.toLowerCase(), a.plays])).toEqual([
      ['new voice', 2],
      ['fresh face', 1],
      ['old band', 1],
    ]);
    expect(r.discoveries.map((a) => a.name)).toEqual(['New Voice', 'Fresh Face']);
    expect(r.newArtists).toBe(2);
  });

  it('counts late night from 23:00 to 03:59 local time', () => {
    play('A', at(2026, 3, 1, 22, 59), 'local', 'Evening');
    play('A', at(2026, 3, 1, 23, 0), 'local', 'Night');
    play('A', at(2026, 3, 2, 2, 30), 'local', 'Night');
    play('A', at(2026, 3, 2, 3, 59), 'local', 'Small Hours');
    play('A', at(2026, 3, 2, 4, 0), 'local', 'Dawn');
    const r = rewind(2026);
    expect(r.latePlays).toBe(3);
    expect(r.lateNight.map((s) => [s.name, s.plays])).toEqual([
      ['Night', 2],
      ['Small Hours', 1],
    ]);
  });
});

describe('saveRewindCards', () => {
  const png = (n: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, n]);

  it('writes each card as a new file and never over one that is there', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-rewind-out-'));
    writeFileSync(join(dir, `${APP_NAME} Rewind 2026 – 3 New to you (2).png`), 'mine');
    const cards = [png(1), png(2), png(3), png(4)];
    const first = await saveRewindCards(dir, 2026, cards);
    expect(first).toEqual([
      `${APP_NAME} Rewind 2026 – 1 Time listening.png`,
      `${APP_NAME} Rewind 2026 – 2 Top artists.png`,
      `${APP_NAME} Rewind 2026 – 3 New to you.png`,
      `${APP_NAME} Rewind 2026 – 4 Late at night.png`,
    ]);
    // The second set skips (2), which has a file of the user's, and takes (3).
    const second = await saveRewindCards(dir, 2026, cards);
    expect(second[0]).toBe(`${APP_NAME} Rewind 2026 – 1 Time listening (3).png`);
    expect(readFileSync(join(dir, `${APP_NAME} Rewind 2026 – 3 New to you (2).png`), 'utf8')).toBe(
      'mine',
    );
    expect(readFileSync(join(dir, first[3] ?? ''))).toEqual(Buffer.from(png(4)));
    expect(readdirSync(dir)).toHaveLength(9);
  });
});
