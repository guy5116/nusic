// Ratings, Loved, counts and history on real SQLite (phase-4 §4.5, ADR-260, ADR-263).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';
import { planLibrary, planRecords } from '../../../scripts/lib/library-plan';
import { dispatch } from '../commands/dispatcher';
import { openDatabase } from '../db/database';
import { createListening, type Listening } from './listening';
import { LibraryRepo } from './repo';

describe('listening', () => {
  let db: Database.Database;
  let ids: number[];
  let current: number | null;
  let changes: number;
  let listening: Listening;
  const row = (id: number | undefined) =>
    db
      .prepare(
        `SELECT rating, loved, play_count AS plays, skip_count AS skips,
           last_played_at AS last FROM tracks WHERE id = ?`,
      )
      .get(id) as { rating: number | null; loved: number; plays: number; skips: number };

  beforeEach(() => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-listening-'));
    const opened = openDatabase({
      file: join(dir, 'library.sqlite'),
      migrationsDir: join(import.meta.dirname, '../db/migrations'),
      backupsDir: join(dir, 'backups'),
      appVersion: '0.0.1',
    });
    if (!opened.ok) throw new Error(opened.error.code);
    db = opened.value.sqlite;
    db.prepare("INSERT INTO library_roots (path, mode) VALUES (?, 'watched')").run(dir);
    new LibraryRepo(db).applyBatch(1, planRecords(planLibrary(4)).slice(0, 4), 1);
    ids = db.prepare('SELECT id FROM tracks ORDER BY id').pluck().all() as number[];
    current = ids[0] ?? null;
    changes = 0;
    listening = createListening({
      sqlite: db,
      current: () => current,
      changed: () => {
        changes++;
      },
    });
  });

  it('rates 0–5 stars, 0 clearing; the playing track without IDs', async () => {
    await dispatch('track.rate', { rating: 4 }, 'palette');
    expect(row(ids[0]).rating).toBe(4);
    await dispatch('track.rate', { trackIds: ids.slice(1, 3), rating: 2 }, 'menu');
    expect([row(ids[1]).rating, row(ids[2]).rating]).toEqual([2, 2]);
    await dispatch('track.rate', { rating: 0 }, 'palette');
    expect(row(ids[0]).rating).toBeNull();
    expect(await dispatch('track.rate', { rating: 6 }, 'menu')).toMatchObject({ ok: false });
    expect(changes).toBe(3);
  });

  it('Loved toggles the playing track (Ctrl+L), or sets it for chosen tracks', async () => {
    await dispatch('track.love', {}, 'keybinding');
    expect(row(ids[0]).loved).toBe(1);
    await dispatch('track.love', {}, 'keybinding');
    expect(row(ids[0]).loved).toBe(0);
    await dispatch('track.love', { trackIds: ids.slice(1), loved: true }, 'menu');
    expect(ids.slice(1).map((id) => row(id).loved)).toEqual([1, 1, 1]);
    current = null;
    await dispatch('track.love', {}, 'keybinding'); // nothing playing: nothing to love
    expect(changes).toBe(3);
  });

  it('writes every listen to the history; plays and skips also count', () => {
    const at = 1_700_000_000_000;
    const base = { trackId: ids[1] ?? 0, startedAt: at, msListened: 40_000 };
    listening.record({ ...base, completed: true, skipped: false });
    listening.record({
      ...base,
      startedAt: at - 5,
      msListened: 5_000,
      completed: false,
      skipped: true,
    });
    listening.record({ ...base, msListened: 9_000, completed: false, skipped: false });
    expect(row(ids[1])).toMatchObject({ plays: 1, skips: 1, last: at });
    const plays = db.prepare('SELECT * FROM plays ORDER BY id').all() as {
      track_snapshot_json: string;
      completed: number;
      source: string;
    }[];
    expect(plays.map((p) => p.completed)).toEqual([1, 0, 0]);
    expect(plays[0]?.source).toBe('local');
    expect(JSON.parse(plays[0]?.track_snapshot_json ?? '{}')).toMatchObject({
      title: expect.any(String) as string,
      artists: expect.any(String) as string,
    });
    expect(changes).toBe(2); // the third changed no counts
    // A track removed since leaves no row (its ID is gone).
    listening.record({ ...base, trackId: 999_999, completed: true, skipped: false });
    expect(db.prepare('SELECT count(*) FROM plays').pluck().get()).toBe(3);
  });

  it('records the output device each listen played on (ADR-467)', () => {
    let device: string | null = 'USB DAC';
    const withDevice = createListening({
      sqlite: db,
      current: () => current,
      changed: () => undefined,
      device: () => device,
    });
    const base = { trackId: ids[1] ?? 0, startedAt: 1, msListened: 40_000 };
    withDevice.record({ ...base, completed: true, skipped: false });
    device = null;
    withDevice.record({ ...base, completed: true, skipped: false });
    expect(db.prepare('SELECT output_device FROM plays ORDER BY id').pluck().all()).toEqual([
      'USB DAC',
      null,
    ]);
  });

  it("runs `recorded` inside the listen's transaction: it lands with the listen or neither does", () => {
    const seen: number[] = [];
    const failing = createListening({
      sqlite: db,
      current: () => null,
      changed: () => undefined,
      recorded: (l) => {
        seen.push(l.trackId);
        db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run(
          `seen-${String(seen.length)}`,
          '1',
        );
        if (seen.length === 2) throw new Error('scrobble queue full');
      },
    });
    const base = {
      trackId: ids[2] ?? 0,
      startedAt: 1,
      msListened: 40_000,
      completed: true,
      skipped: false,
    };
    failing.record(base);
    expect(() => {
      failing.record(base);
    }).toThrow();
    expect(db.prepare('SELECT count(*) FROM plays').pluck().get()).toBe(1);
    expect(row(ids[2]).plays).toBe(1);
    expect(db.prepare("SELECT count(*) FROM meta WHERE key LIKE 'seen-%'").pluck().get()).toBe(1);
  });
});
