// The listening dashboard on real SQLite (phase-4 §4.9, ADR-306): local plays only, imported
// history counted apart, songs gone from the library kept by their snapshot, local days and hours.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';
import { planLibrary, planRecords } from '../../../scripts/lib/library-plan';
import { openDatabase } from '../db/database';
import { LibraryRepo } from './repo';
import { createStats, streaks } from './stats';

const DAY = 86_400_000;
/** A Wednesday, 21:30 local time. */
const NOW = new Date(2026, 5, 17, 21, 30).getTime();

describe('streaks', () => {
  it('finds the longest run and the one reaching today or yesterday', () => {
    const days = ['2026-02-26', '2026-02-27', '2026-02-28', '2026-03-01', '2026-03-03'];
    expect(streaks(days, '2026-03-03')).toEqual({ current: 1, longest: 4 });
    expect(streaks(days, '2026-03-04')).toEqual({ current: 1, longest: 4 });
    expect(streaks(days, '2026-03-05')).toEqual({ current: 0, longest: 4 });
    expect(streaks([], '2026-03-05')).toEqual({ current: 0, longest: 0 });
  });
});

describe('stats', () => {
  let db: Database.Database;
  let ids: number[];
  const stats = () => createStats(db);
  const play = (
    trackId: number | null,
    startedAt: number,
    opts: { ms?: number; completed?: boolean; source?: string; snap?: object } = {},
  ): void => {
    db.prepare(
      `INSERT INTO plays (track_id, track_snapshot_json, started_at, ms_listened, completed,
         skipped, source) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      trackId,
      JSON.stringify(opts.snap ?? { title: 'x', artists: 'y', album: 'z' }),
      startedAt,
      opts.ms ?? 60_000,
      opts.completed === false ? 0 : 1,
      opts.completed === false ? 1 : 0,
      opts.source ?? 'local',
    );
  };
  const track = (id: number | undefined) =>
    db
      .prepare(
        `SELECT t.title, al.title AS album, (SELECT a.name FROM track_artists ta JOIN artists a
           ON a.id = ta.artist_id WHERE ta.track_id = t.id ORDER BY ta.position LIMIT 1) AS artist,
           (SELECT ta.artist_id FROM track_artists ta WHERE ta.track_id = t.id
             ORDER BY ta.position LIMIT 1) AS artistId, t.album_id AS albumId
         FROM tracks t LEFT JOIN albums al ON al.id = t.album_id WHERE t.id = ?`,
      )
      .get(id) as {
      title: string;
      album: string;
      artist: string;
      artistId: number;
      albumId: number;
    };

  beforeEach(() => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-stats-'));
    const opened = openDatabase({
      file: join(dir, 'library.sqlite'),
      migrationsDir: join(import.meta.dirname, '../db/migrations'),
      backupsDir: join(dir, 'backups'),
      appVersion: '0.0.1',
    });
    if (!opened.ok) throw new Error(opened.error.code);
    db = opened.value.sqlite;
    db.prepare("INSERT INTO library_roots (path, mode) VALUES (?, 'watched')").run(dir);
    // Tracks from three different albums.
    new LibraryRepo(db).applyBatch(1, planRecords(planLibrary(40)).slice(0, 40), 1);
    const all = db.prepare('SELECT id, album_id FROM tracks ORDER BY id').all() as {
      id: number;
      album_id: number;
    }[];
    const albums = [...new Set(all.map((r) => r.album_id))].slice(0, 3);
    ids = albums.map((a) => all.find((r) => r.album_id === a)?.id ?? 0);
  });

  it('is empty without plays', () => {
    const s = stats().get('all', NOW);
    expect(s).toMatchObject({ plays: 0, imported: 0, listenedMs: 0, tracks: [], artists: [] });
    expect(s.streak).toEqual({ current: 0, longest: 0 });
    expect(s.hours.flat().every((n) => n === 0)).toBe(true);
  });

  it('counts plays and time by period; skips add time only; imported plays are counted apart', () => {
    const [a = 0, b = 0] = ids;
    play(a, NOW - 1 * DAY, { ms: 100_000 });
    play(a, NOW - 2 * DAY, { ms: 100_000, source: 'import:lastfm' });
    play(b, NOW - 3 * DAY, { ms: 5_000, completed: false }); // a skip
    play(b, NOW - 20 * DAY);
    play(b, NOW - 200 * DAY);
    play(b, NOW - 900 * DAY);
    const at = (p: 'week' | 'month' | 'year' | 'all') => stats().get(p, NOW);
    expect(at('week')).toMatchObject({ plays: 2, imported: 1, listenedMs: 205_000 });
    expect(at('month').plays).toBe(3);
    expect(at('year').plays).toBe(4);
    expect(at('all').plays).toBe(5);
  });

  it('ranks songs, artists and albums as the library has them, and labels imported plays', () => {
    const [a = 0, b = 0, c = 0] = ids;
    for (let i = 0; i < 3; i++) play(a, NOW - i * DAY);
    play(b, NOW - DAY);
    play(b, NOW - 2 * DAY, { source: 'import:spotify' });
    play(c, NOW - DAY);
    const s = stats().get('all', NOW);
    const ta = track(a);
    expect(s.tracks.map((r) => [r.id, r.plays, r.imported])).toEqual([
      [a, 3, 0],
      [b, 2, 1],
      [c, 1, 0],
    ]);
    expect(s.tracks[0]).toMatchObject({ name: ta.title });
    expect(s.tracks[0]?.sub).toContain(ta.artist);
    expect(s.albums[0]).toMatchObject({ id: ta.albumId, name: ta.album, plays: 3 });
    expect(s.artists[0]).toMatchObject({ id: ta.artistId, name: ta.artist, sub: null });
  });

  it('keeps a song gone from the library by its snapshot, counted for its first artist', () => {
    const [a = 0] = ids;
    const ta = track(a);
    play(a, NOW - DAY);
    const artists = `${ta.artist.toUpperCase()}, Someone Else`;
    const gone = { title: 'Gone Song', artists, album: 'Gone Album' };
    play(null, NOW - DAY, { snap: gone });
    play(null, NOW - 2 * DAY, { snap: { ...gone, title: 'gone song' } });
    const s = stats().get('all', NOW);
    expect(s.tracks[0]).toMatchObject({ id: null, name: 'Gone Song', plays: 2 });
    expect(s.tracks[0]?.sub).toBe(gone.artists);
    // The artist's library row and the snapshot's first name are one artist.
    expect(s.artists).toEqual([
      { id: ta.artistId, name: ta.artist, sub: null, plays: 3, imported: 0 },
    ]);
    expect(s.albums.find((r) => r.id === null)).toMatchObject({ name: 'Gone Album', plays: 2 });
  });

  it('maps plays to local weekday and hour, and counts streaks in local days', () => {
    const [a = 0] = ids;
    play(a, NOW); // Wednesday 21:30
    play(a, NOW - DAY); // Tuesday 21:30
    play(a, new Date(2026, 5, 15, 7, 5).getTime()); // Monday 07:05
    play(a, NOW - 10 * DAY);
    const s = stats().get('week', NOW);
    expect(s.hours[3]?.[21]).toBe(1);
    expect(s.hours[2]?.[21]).toBe(1);
    expect(s.hours[1]?.[7]).toBe(1);
    expect(s.hours.flat().reduce((x, y) => x + y)).toBe(3);
    expect(s.streak).toEqual({ current: 3, longest: 3 });
  });

  it('lists at most 100 rows', () => {
    const many = db.prepare('SELECT id FROM tracks LIMIT 40').pluck().all() as number[];
    for (const id of many) play(id, NOW - DAY);
    for (let i = 0; i < 70; i++)
      play(null, NOW - DAY, { snap: { title: `S${String(i)}`, artists: 'A', album: '' } });
    const s = stats().get('all', NOW);
    expect(s.tracks).toHaveLength(100);
    // Without an album name, a snapshot counts for no album.
    expect(s.albums.every((r) => r.name !== '')).toBe(true);
  });
});
