// Smart playlist rules on real SQLite (phase-4 §4.5): every field and operator, nesting, sort and
// limit, and the exit criteria "rule compilation is parameterized (injection fixture)" and
// "smart playlists update when play counts change".
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';
import { planLibrary, planRecords } from '../../../scripts/lib/library-plan';
import {
  BUILTIN_SMART,
  SmartRulesSchema,
  type SmartGroup,
  type SmartRule,
  type SmartRules,
} from '../../shared/smart';
import { openDatabase } from '../db/database';
import { createListening } from './listening';
import { PlaylistRepo } from './playlists';
import { LibraryRepo } from './repo';
import { compile, cutoff, smartQuery } from './smart';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 16, 12);

function open(n: number): { db: Database.Database; ids: number[] } {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-smart-'));
  const opened = openDatabase({
    file: join(dir, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const db = opened.value.sqlite;
  db.prepare("INSERT INTO library_roots (path, mode) VALUES (?, 'watched')").run(dir);
  new LibraryRepo(db).applyBatch(1, planRecords(planLibrary(n)).slice(0, n), 1);
  const ids = db.prepare('SELECT id FROM tracks ORDER BY id').pluck().all() as number[];
  return { db, ids };
}

const rules = (r: (SmartRule | SmartGroup)[], over: Partial<SmartRules> = {}): SmartRules => ({
  match: 'all',
  rules: r,
  sort: { by: 'year', desc: false },
  limit: null,
  ...over,
});

describe('smart playlist rules', () => {
  let db: Database.Database;
  let ids: number[];
  /** Track IDs by index; sets columns on them. */
  const set = (i: number, cols: Record<string, unknown>): void => {
    const keys = Object.keys(cols);
    db.prepare(
      `UPDATE tracks SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`,
    ).run({ ...cols, id: ids[i] });
  };
  const run = (r: SmartRules): number[] => smartQuery(db, r, NOW);
  const idx = (r: SmartRules): number[] => run(r).map((id) => ids.indexOf(id));

  beforeEach(() => {
    ({ db, ids } = open(8));
    // Known values on every track, so each rule's answer is exact.
    ids.forEach((_, i) => {
      set(i, {
        title: `Song ${String(i)}`,
        year: 2000 + i,
        duration_ms: (100 + i) * 1000,
        play_count: i,
        skip_count: 0,
        rating: null,
        loved: 0,
        added_at: NOW - i * 10 * DAY,
        last_played_at: null,
        genres_json: '["Rock"]',
      });
    });
  });

  it('compares text folded for case and diacritics, on any credited artist or genre', () => {
    set(1, { title: 'Café Société' });
    set(2, { title: '100% Pure_Joy' });
    set(3, { genres_json: '["Jazz","Électro"]' });
    expect(idx(rules([{ field: 'title', op: 'contains', value: 'CAFE' }]))).toEqual([1]);
    expect(idx(rules([{ field: 'title', op: 'is', value: 'cafe societe' }]))).toEqual([1]);
    expect(idx(rules([{ field: 'title', op: 'startsWith', value: 'café' }]))).toEqual([1]);
    expect(idx(rules([{ field: 'genre', op: 'is', value: 'electro' }]))).toEqual([3]);
    expect(idx(rules([{ field: 'genre', op: 'isNot', value: 'rock' }]))).toEqual([3]);
    expect(run(rules([{ field: 'title', op: 'notContains', value: 'song' }]))).toHaveLength(2);
    const artist = db
      .prepare(
        `SELECT a.name FROM track_artists ta JOIN artists a ON a.id = ta.artist_id
         WHERE ta.track_id = ? AND ta.position = 0`,
      )
      .pluck()
      .get(ids[0]) as string;
    const byArtist = run(rules([{ field: 'artist', op: 'is', value: artist.toUpperCase() }]));
    expect(byArtist).toContain(ids[0]);
    // Empty text: every song contains it, even one with no artist or genre.
    db.prepare('DELETE FROM track_artists WHERE track_id = ?').run(ids[0]);
    expect(run(rules([{ field: 'artist', op: 'contains', value: '' }]))).toHaveLength(8);
    expect(run(rules([{ field: 'genre', op: 'startsWith', value: '' }]))).toHaveLength(8);
    expect(run(rules([{ field: 'artist', op: 'notContains', value: '' }]))).toEqual([]);
  });

  it('compares numbers, Loved and relative dates', () => {
    set(2, { rating: 4, loved: 1, last_played_at: NOW - 200 * DAY });
    set(5, { rating: 5, last_played_at: NOW - 2 * DAY });
    expect(idx(rules([{ field: 'year', op: 'atLeast', value: 2006 }]))).toEqual([6, 7]);
    expect(idx(rules([{ field: 'duration', op: 'atMost', value: 101 }]))).toEqual([0, 1]);
    expect(idx(rules([{ field: 'rating', op: 'atLeast', value: 4 }]))).toEqual([2, 5]);
    expect(run(rules([{ field: 'rating', op: 'is', value: 0 }]))).toHaveLength(6);
    expect(idx(rules([{ field: 'plays', op: 'isNot', value: 0 }]))).toHaveLength(7);
    expect(idx(rules([{ field: 'loved', op: 'is', value: true }]))).toEqual([2]);
    const lastMonth = { amount: 1, unit: 'months' } as const;
    expect(idx(rules([{ field: 'lastPlayed', op: 'inLast', value: lastMonth }]))).toEqual([5]);
    // Never played is not in the last month either.
    expect(run(rules([{ field: 'lastPlayed', op: 'notInLast', value: lastMonth }]))).toHaveLength(
      7,
    );
    const twoWeeks = { amount: 2, unit: 'weeks' } as const;
    expect(idx(rules([{ field: 'added', op: 'inLast', value: twoWeeks }]))).toEqual([0, 1]);
  });

  it('nests AND and OR groups; an empty group narrows nothing', () => {
    // year ≥ 2006 OR (rating 0 AND plays ≤ 1)
    const r = rules(
      [
        { field: 'year', op: 'atLeast', value: 2006 },
        {
          match: 'all',
          rules: [
            { field: 'rating', op: 'is', value: 0 },
            { field: 'plays', op: 'atMost', value: 1 },
          ],
        },
        { match: 'any', rules: [] },
      ],
      { match: 'any' },
    );
    expect(idx(r)).toEqual([0, 1, 6, 7]);
    expect(run(rules([]))).toHaveLength(8);
  });

  it('sorts, limits and leaves out missing files', () => {
    const r = rules([], { sort: { by: 'plays', desc: true }, limit: 3 });
    expect(idx(r)).toEqual([7, 6, 5]);
    set(7, { missing_since: NOW });
    expect(idx(r)).toEqual([6, 5, 4]);
  });

  it('binds every value: the injection fixture matches literally and leaves the database whole', () => {
    const hostile = [
      "'; DROP TABLE tracks; --",
      "x') OR 1=1 --",
      '" OR ""="',
      '%',
      '_',
      '\\',
      '*/ SELECT * FROM meta /*',
      `nusic_fold(title)`,
    ];
    set(4, { title: hostile[0] });
    const all = hostile.flatMap((value) =>
      (['contains', 'notContains', 'is', 'isNot', 'startsWith'] as const).flatMap((op) =>
        (['title', 'artist', 'album', 'genre'] as const).map((field) => ({ field, op, value })),
      ),
    );
    for (const r of all) {
      const c = compile(rules([r]), NOW);
      // The SQL text is the same whatever the value: nothing the user typed is in it.
      expect(c.sql).toBe(compile(rules([{ ...r, value: 'safe' }]), NOW).sql);
      run(rules([r]));
    }
    // `%`, `_` and `\` are themselves, not wildcards.
    expect(idx(rules([{ field: 'title', op: 'contains', value: '%' }]))).toEqual([]);
    expect(idx(rules([{ field: 'title', op: 'contains', value: '_' }]))).toEqual([]);
    expect(idx(rules([{ field: 'title', op: 'is', value: hostile[0] ?? '' }]))).toEqual([4]);
    expect(db.prepare('SELECT count(*) FROM tracks').pluck().get()).toBe(8);
    // Field, operator and sort names are closed lists: anything else never reaches SQL.
    const bad = [
      { ...rules([]), sort: { by: 'title; DROP TABLE tracks', desc: false } },
      rules([{ field: 'title) OR (1', op: 'is', value: 'x' } as unknown as SmartRule]),
      rules([{ field: 'title', op: 'LIKE', value: 'x' } as unknown as SmartRule]),
      rules([{ field: 'year', op: 'is', value: '1 OR 1' } as unknown as SmartRule]),
    ];
    for (const b of bad) expect(SmartRulesSchema.safeParse(b).success).toBe(false);
  });

  it('refuses rules nested too deep or too many', () => {
    let g: SmartGroup = { match: 'all', rules: [] };
    for (let i = 0; i < 4; i++) g = { match: 'all', rules: [g] };
    expect(SmartRulesSchema.safeParse(rules(g.rules)).success).toBe(false);
    const many = Array.from({ length: 60 }, () => ({
      match: 'all' as const,
      rules: [{ field: 'year', op: 'is', value: 1 } as const],
    }));
    expect(SmartRulesSchema.safeParse(rules(many)).success).toBe(false);
    const rating = (value: number) => rules([{ field: 'rating', op: 'atLeast', value }]);
    expect(SmartRulesSchema.safeParse(rating(5)).success).toBe(true);
    expect(SmartRulesSchema.safeParse(rating(6)).success).toBe(false);
    for (const b of BUILTIN_SMART) expect(SmartRulesSchema.safeParse(b.rules).success).toBe(true);
  });

  it('counts calendar months back from now', () => {
    expect(cutoff(Date.UTC(2026, 2, 31, 9), 1, 'months')).toBe(Date.UTC(2026, 1, 28, 9));
    expect(cutoff(Date.UTC(2026, 2, 31), 13, 'months')).toBe(Date.UTC(2025, 1, 28));
    expect(cutoff(Date.UTC(2024, 4, 15), 3, 'months')).toBe(Date.UTC(2024, 1, 15));
    expect(cutoff(NOW, 2, 'weeks')).toBe(NOW - 14 * DAY);
  });

  it('a smart playlist updates when play counts change', () => {
    const repo = new PlaylistRepo(db, () => NOW);
    const most = repo.createSmart('Most played', {
      match: 'all',
      rules: [{ field: 'plays', op: 'atLeast', value: 7 }],
      sort: { by: 'plays', desc: true },
      limit: null,
    });
    expect(repo.get(most)?.trackIds).toEqual([ids[7]]);
    const listening = createListening({
      sqlite: db,
      current: () => null,
      changed: () => undefined,
    });
    for (let i = 0; i < 2; i++)
      listening.record({
        trackId: ids[6] ?? 0,
        startedAt: NOW,
        msListened: 40_000,
        completed: true,
        skipped: false,
      });
    expect(repo.get(most)?.trackIds).toEqual([ids[6], ids[7]]);
    expect(repo.list().find((p) => p.id === most)?.count).toBe(2);
  });
});
