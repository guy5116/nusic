// Browse and search on real SQLite (testing.md §2), including the phase-1 exit criterion:
// search returns in ≤ 50 ms on the 50,000-track fixture, CJK substring and diacritic-insensitive
// queries included. The fixture is gen-library's plan written straight to the repository, which
// takes seconds instead of scanning 50,000 files (ADR-062).
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { beforeAll, describe, expect, it } from 'vitest';
import { planLibrary, planRecords } from '../../../scripts/lib/library-plan';
import { columnIds, type ListSource } from '../../shared/library';
import { plainLyrics } from '../../shared/lyrics';
import type { ScanRecord, Tags } from '../../shared/scanner-protocol';
import { openDatabase } from '../db/database';
import { LibraryRepo } from './repo';
import { parseQuery, Search } from './search';

function open(): Database.Database {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-search-'));
  const opened = openDatabase({
    file: join(dir, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const { sqlite } = opened.value;
  sqlite.prepare("INSERT INTO library_roots (path, mode) VALUES ('/music', 'watched')").run();
  return sqlite;
}

function load(sqlite: Database.Database, records: readonly ScanRecord[]): void {
  const repo = new LibraryRepo(sqlite);
  for (let i = 0; i < records.length; i += 500) repo.applyBatch(1, records.slice(i, i + 500), 1);
}

const blank: Tags = {
  ...((planRecords(planLibrary(1))[0] as ScanRecord).tags as Tags),
  title: null,
  artist: null,
  album: null,
  albumArtist: null,
  compilation: false,
  trackNo: null,
  trackTotal: null,
  discNo: null,
  discTotal: null,
  year: null,
  genres: [],
};
const record = (rel: string, tags: Partial<Tags>): ScanRecord => ({
  rel,
  size: rel.length,
  mtimeMs: 1,
  error: null,
  tags: { ...blank, ...tags },
});

/**
 * Budgets are set on the reference machine (testing.md §8). Shared CI runners time these
 * statements at about twice the dev machine, so CI allows double (ADR-088); locally they hold.
 */
const SCALE = process.env.CI ? 2 : 1;

/** Median of five runs after a warm-up: one GC pause doesn't fail a budget, a slow path does. */
function timed<T>(fn: () => T): { value: T; ms: number } {
  let value = fn();
  const runs: number[] = [];
  for (let i = 0; i < 5; i++) {
    const t = performance.now();
    value = fn();
    runs.push(performance.now() - t);
  }
  runs.sort((a, b) => a - b);
  return { value, ms: runs[2] ?? Infinity };
}

/**
 * Times every statement this connection runs. `slowest()` is the statement with the highest
 * median time, matching `timed`: one GC pause doesn't fail a budget, a slow statement does.
 */
function timeStatements(sqlite: Database.Database): { slowest: () => { ms: number; sql: string } } {
  const times = new Map<string, number[]>();
  const prepare = sqlite.prepare.bind(sqlite);
  sqlite.prepare = ((sql: string) => {
    const st = prepare(sql);
    const methods = st as unknown as Record<'all' | 'get', (...a: unknown[]) => unknown>;
    for (const m of ['all', 'get'] as const) {
      const run = methods[m].bind(st);
      methods[m] = (...a: unknown[]) => {
        const t = performance.now();
        const r = run(...a);
        const list = times.get(sql) ?? [];
        list.push(performance.now() - t);
        times.set(sql, list);
        return r;
      };
    }
    return st;
  }) as typeof sqlite.prepare;
  return {
    slowest: () => {
      let worst = { ms: 0, sql: '' };
      for (const [sql, list] of times) {
        const sorted = [...list].sort((a, b) => a - b);
        const ms = sorted[sorted.length >> 1] ?? 0;
        if (ms > worst.ms) worst = { ms, sql };
      }
      return worst;
    },
  };
}

describe('parseQuery', () => {
  it('splits filters from free text', () => {
    expect(parseQuery('neon artist:"Daft Punk" year:1990-1999 genre:jazz album:x Rivers')).toEqual({
      terms: ['neon', 'Rivers'],
      artist: ['Daft Punk'],
      album: ['x'],
      genre: ['jazz'],
      lyrics: [],
      year: [1990, 1999],
    });
    expect(parseQuery('LYRICS:"we are" lyrics:').lyrics).toEqual(['we are']);
    expect(parseQuery('YEAR:2001').year).toEqual([2001, 2001]);
    expect(parseQuery('year:2001..1999').year).toEqual([1999, 2001]);
    expect(parseQuery('year:soon "two words" other:thing').terms).toEqual([
      'soon',
      'two words',
      'other:thing',
    ]);
    expect(parseQuery('  artist:  ')).toEqual({
      terms: [],
      artist: [],
      album: [],
      genre: [],
      lyrics: [],
      year: null,
    });
  });
});

describe('browse and search on a small library', () => {
  let sqlite: Database.Database;
  let s: Search;
  beforeAll(() => {
    sqlite = open();
    load(sqlite, [
      record('Daft Punk/Discovery/01.mp3', {
        title: 'One More Time',
        artist: 'Daft Punk',
        album: 'Discovery',
        albumArtist: 'Daft Punk',
        trackNo: 1,
        year: 2001,
        genres: ['Electronic'],
        durationMs: 320_000,
        lyrics: plainLyrics("One more time\nWe're gonna celebrate"),
      }),
      record('Daft Punk/Discovery/02.mp3', {
        title: 'Aerodynamic',
        artist: 'Daft Punk',
        album: 'Discovery',
        albumArtist: 'Daft Punk',
        trackNo: 2,
        year: 2001,
        genres: ['Electronic', 'House'],
        durationMs: 212_000,
      }),
      record('Beyoncé/Lemonade/01.mp3', {
        title: 'Café Société',
        artist: 'Beyoncé feat. Jack White',
        album: 'Lemonade',
        trackNo: 1,
        year: 2016,
        genres: ['Pop'],
        durationMs: 200_000,
        lyrics: plainLyrics('Bonjour café\n\nDancing tonight'),
      }),
      record('jp/夜明けのうた.mp3', {
        title: '夜明けのうた',
        artist: '東京事変',
        album: 'The 東京の夜',
        year: 2004,
        genres: ['J-Pop'],
        durationMs: 250_000,
      }),
      record('loose.mp3', { title: 'Zebra', artist: null, durationMs: 1_000 }),
      record('gone.mp3', { title: 'Missing One', artist: 'Daft Punk', durationMs: 2_000 }),
    ]);
    sqlite.prepare("UPDATE tracks SET missing_since = 1 WHERE rel_path = 'gone.mp3'").run();
    sqlite.prepare("UPDATE tracks SET play_count = 5 WHERE title = 'Aerodynamic'").run();
    s = new Search(sqlite);
  });

  const titles = (ids: readonly number[]): string[] => {
    const rows = new Map(s.rows(ids).map((r) => [r.id, r.title]));
    return ids.map((id) => rows.get(id) ?? '?');
  };

  it('sorts Songs by every column, both ways, without missing tracks', () => {
    for (const by of columnIds) {
      const up = s.list({ kind: 'all', sort: { by, desc: false } });
      const down = s.list({ kind: 'all', sort: { by, desc: true } });
      expect(up).toHaveLength(5);
      expect(down).toEqual([...up].reverse());
    }
    expect(titles(s.list({ kind: 'all', sort: { by: 'title', desc: false } }))).toEqual([
      'Aerodynamic',
      'Café Société',
      'One More Time',
      'Zebra',
      '夜明けのうた',
    ]);
    // Artist order: unknown artist first, then by artist, then album order within.
    expect(titles(s.list({ kind: 'all', sort: { by: 'artist', desc: false } }))).toEqual([
      'Zebra',
      'Café Société',
      'One More Time',
      'Aerodynamic',
      '夜明けのうた',
    ]);
    expect(titles(s.list({ kind: 'all', sort: { by: 'plays', desc: true } })).slice(0, 1)).toEqual([
      'Aerodynamic',
    ]);
  });

  it('groups Songs by album for an album sort, with each run start (ADR-422)', () => {
    for (const by of ['artist', 'album', 'track', 'year'] as const)
      for (const desc of [false, true]) {
        const sort = { by, desc };
        const { ids, starts } = s.songsByAlbum(sort);
        expect(ids).toEqual(s.list({ kind: 'all', sort }));
        // A start wherever the album changes, and only there.
        const albums = s.rows(ids).map((r) => [r.id, r.albumId] as const);
        const album = new Map(albums);
        const want = ids.flatMap((id, i) =>
          i === 0 || album.get(id) !== album.get(ids[i - 1] ?? 0) ? [i] : [],
        );
        expect(starts, `${by} ${String(desc)}`).toEqual(want);
      }
    // Artist order: Zebra (no album), Lemonade, Discovery (two tracks), the 東京 album.
    expect(s.songsByAlbum({ by: 'artist', desc: false }).starts).toEqual([0, 1, 2, 4]);
  });

  it("gives each row its cover, else its album's, once the thumbnails are ready", () => {
    const [one, aero] = s.search('discovery').tracks;
    const hash = (c: string): string => c.repeat(64);
    const cover = sqlite.prepare(
      "INSERT INTO covers (hash, mime, bytes, state) VALUES (?, 'image/jpeg', 1, ?)",
    );
    cover.run(hash('a'), 'ready');
    cover.run(hash('b'), 'ready');
    cover.run(hash('c'), 'pending');
    sqlite.prepare("UPDATE albums SET cover_hash = ? WHERE title = 'Discovery'").run(hash('a'));
    sqlite.prepare('UPDATE tracks SET cover_hash = ? WHERE id = ?').run(hash('b'), one ?? 0);
    const art = (id: number | undefined): string | null | undefined => s.rows([id ?? 0])[0]?.art;
    expect(art(one)).toBe(hash('b'));
    expect(art(aero)).toBe(hash('a'));
    sqlite.prepare('UPDATE tracks SET cover_hash = ? WHERE id = ?').run(hash('c'), one ?? 0);
    expect(art(one)).toBe(hash('a')); // its own isn't ready: the album's
    expect(art(s.search('zebra').tracks[0])).toBeNull();
    sqlite.prepare('UPDATE albums SET cover_hash = NULL').run();
    sqlite.prepare('UPDATE tracks SET cover_hash = NULL').run();
    sqlite.prepare('DELETE FROM covers').run();
  });

  it('finds the first track in list order whose sort column starts with typed text', () => {
    const byTitle = s.list({ kind: 'all', sort: { by: 'title', desc: false } });
    const byArtist = s.list({ kind: 'all', sort: { by: 'artist', desc: false } });
    const title = (id: number | null): string => (id === null ? '-' : (titles([id])[0] ?? '?'));
    expect(title(s.find(byTitle, 'title', 'Ae'))).toBe('Aerodynamic');
    expect(title(s.find(byTitle, 'title', 'cafe s'))).toBe('Café Société'); // no diacritics
    expect(title(s.find(byTitle, 'title', '夜明'))).toBe('夜明けのうた');
    expect(title(s.find(byArtist, 'artist', 'daft'))).toBe('One More Time'); // list order wins
    expect(title(s.find([...byArtist].reverse(), 'artist', 'daft'))).toBe('Aerodynamic');
    expect(title(s.find(byArtist, 'album', 'the disc'))).toBe('One More Time'); // article dropped
    expect(s.find(byTitle, 'title', 'missing')).toBeNull(); // missing tracks never match
    expect(s.find(byTitle, 'title', 'zz')).toBeNull();
    expect(s.find(byTitle, 'title', '  ')).toBeNull();
  });

  it('returns rows with credits, album and genres', () => {
    const [id] = s.search('cafe').tracks;
    const [row] = s.rows([id ?? 0]);
    expect(row).toMatchObject({
      title: 'Café Société',
      artist: 'Beyoncé, Jack White',
      album: 'Lemonade',
      year: 2016,
      genre: 'Pop',
      trackNo: 1,
      durationMs: 200_000,
      plays: 0,
    });
    expect(row?.artistId).toBe(s.artists().find((a) => a.name === 'Beyoncé')?.id);
    expect(s.rows([999_999])).toEqual([]);
  });

  it('lists albums, artists and genres, with details', () => {
    expect(s.albums().map((a) => a.title)).toEqual(['Discovery', 'Lemonade', 'The 東京の夜']);
    const discovery = s.albums()[0];
    const detail = s.album(discovery?.id ?? 0);
    expect(detail).toMatchObject({
      title: 'Discovery',
      artist: 'Daft Punk',
      year: 2001,
      durationMs: 532_000,
      genres: ['Electronic', 'House'],
      art: null,
    });
    expect(titles(detail?.trackIds ?? [])).toEqual(['One More Time', 'Aerodynamic']);
    expect(s.album(999_999)).toBeNull();

    expect(s.artists().map((a) => a.name)).toEqual([
      'Beyoncé',
      'Daft Punk',
      'Jack White',
      '東京事変',
    ]);
    const daft = s.artists().find((a) => a.name === 'Daft Punk');
    const artist = s.artist(daft?.id ?? 0);
    expect(artist?.trackCount).toBe(2); // the missing track doesn't count
    expect(artist?.albums.map((a) => a.title)).toEqual(['Discovery']);
    expect(titles(artist?.top ?? [])).toEqual(['Aerodynamic']); // played tracks only
    expect(titles(s.list({ kind: 'artist', id: daft?.id ?? 0 }))).toEqual([
      'One More Time',
      'Aerodynamic',
    ]);
    const jack = s.artists().find((a) => a.name === 'Jack White');
    expect(s.artist(jack?.id ?? 0)?.albums.map((a) => a.title)).toEqual(['Lemonade']);

    expect(s.genres()).toEqual([
      { name: 'Electronic', count: 2 },
      { name: 'House', count: 1 },
      { name: 'J-Pop', count: 1 },
      { name: 'Pop', count: 1 },
    ]);
    expect(titles(s.list({ kind: 'genre', name: 'Electronic' }))).toEqual([
      'One More Time',
      'Aerodynamic',
    ]);
    expect(s.list({ kind: 'genre', name: 'Nope' })).toEqual([]);
  });

  it('lists folders and the tracks under one', () => {
    const [root] = s.folders();
    expect(root?.name).toBe('music');
    expect(root?.dirs).toEqual([
      { dir: '', count: 1 },
      { dir: 'Beyoncé/Lemonade/', count: 1 },
      { dir: 'Daft Punk/Discovery/', count: 2 },
      { dir: 'jp/', count: 1 },
    ]);
    const folder = (dir: string): ListSource => ({ kind: 'folder', rootId: 1, dir });
    expect(titles(s.list(folder('Daft Punk/')))).toEqual(['One More Time', 'Aerodynamic']);
    expect(titles(s.list(folder('')))).toEqual([
      'Zebra',
      'Café Société',
      'One More Time',
      'Aerodynamic',
      '夜明けのうた',
    ]);
  });

  it('searches by prefix, without diacritics, by substring and in CJK', () => {
    const find = (q: string): string[] => titles(s.search(q).tracks);
    expect(find('aero')).toEqual(['Aerodynamic']);
    expect(find('one mo')).toEqual(['One More Time']);
    expect(find('beyonce')).toEqual(['Café Société']);
    expect(find('CAFE societe')).toEqual(['Café Société']);
    expect(find('odynam')).toEqual(['Aerodynamic']); // no word starts so: substring
    expect(find('afe soc')).toEqual(['Café Société']); // substring, diacritics ignored
    expect(find('のうた')).toEqual(['夜明けのうた']);
    expect(find('明け')).toEqual(['夜明けのうた']); // two CJK characters: below trigram length
    expect(find('東京')).toEqual(['夜明けのうた']); // by artist
    expect(find('missing')).toEqual([]);
    expect(find('"')).toEqual([]);
    expect(s.search('').tracks).toEqual([]);
  });

  it('applies filters and groups albums and artists', () => {
    const find = (q: string): string[] => titles(s.search(q).tracks);
    expect(find('artist:daft')).toEqual(['One More Time', 'Aerodynamic']);
    expect(find('artist:"jack white"')).toEqual(['Café Société']);
    expect(find('year:2001 aero')).toEqual(['Aerodynamic']);
    expect(find('year:2002-2020')).toEqual(['Café Société', '夜明けのうた']);
    expect(find('genre:house')).toEqual(['Aerodynamic']);
    expect(find('album:disc time')).toEqual(['One More Time']);

    const r = s.search('d');
    expect(r.albums.map((a) => a.title)).toEqual(['Discovery']);
    expect(r.artists.map((a) => a.name)).toEqual(['Daft Punk']);
    expect(s.search('東京').albums.map((a) => a.title)).toEqual(['The 東京の夜']);
    expect(s.search('東京').artists.map((a) => a.name)).toEqual(['東京事変']);
    // Filters only: the groups come from the matching tracks.
    const f = s.search('year:2016');
    expect(f.albums.map((a) => a.title)).toEqual(['Lemonade']);
    expect(f.artists.map((a) => a.name)).toEqual(['Beyoncé', 'Jack White']);
    // A name match narrowed by a filter.
    expect(s.search('discovery year:2016').albums).toEqual([]);
    expect(s.search('discovery year:2001').albums.map((a) => a.title)).toEqual(['Discovery']);
  });

  it('finds songs by their lyrics, with the words in context (phase-4 §4.7)', () => {
    const hits = (q: string): [string | undefined, string][] =>
      s.search(q).lyrics.map((h) => [titles([h.id])[0], h.line]);
    expect(hits('celebr')).toEqual([['One More Time', "We're gonna celebrate"]]);
    expect(s.search('celebr').tracks).toEqual([]); // not a title, artist or album
    expect(titles(s.search('lyrics:celebr').tracks)).toEqual(['One More Time']);
    expect(titles(s.search('lyrics:cafe').tracks)).toEqual(['Café Société']); // no diacritics
    expect(hits('tonight year:2001')).toEqual([]);
    expect(hits('tonight year:2016')).toEqual([['Café Société', 'Dancing tonight']]);
    expect(hits('bonjour tonight')).toEqual([['Café Société', 'Bonjour café']]); // the first line
    expect(hits('artist:daft')).toEqual([]); // no words: no group
    expect(hits('"')).toEqual([]);
  });

  it('migration 0004 backfills the same sort keys the repository writes', () => {
    const snapshot = (): unknown[] =>
      sqlite
        .prepare('SELECT id, artist_sort, album_sort FROM tracks ORDER BY id')
        .all()
        .concat(sqlite.prepare('SELECT id, sort_key FROM albums ORDER BY id').all());
    const before = snapshot();
    const sql = readFileSync(join(import.meta.dirname, '../db/migrations/0004_browse.sql'), 'utf8');
    for (const statement of sql.split('--> statement-breakpoint'))
      if (/^\s*UPDATE/m.test(statement.replace(/^--.*$/gm, ''))) sqlite.exec(statement);
    expect(snapshot()).toEqual(before);
  });
});

describe('50,000-track library', () => {
  let s: Search;
  let statements: ReturnType<typeof timeStatements>;
  beforeAll(
    () => {
      const sqlite = open();
      load(sqlite, planRecords(planLibrary(50_000)));
      statements = timeStatements(sqlite);
      s = new Search(sqlite);
      // Building the library is setup, not the measured search: Windows runners write it slowly.
    },
    process.platform === 'win32' ? 300_000 : 120_000,
  );

  it('searches in ≤ 50 ms, including CJK substrings and diacritic-insensitive queries', () => {
    const queries: [string, number][] = [
      ['neon', 1],
      ['midnight riv', 1],
      ['e', 1],
      ['の夜', 1], // CJK substring, two characters
      ['明けのう', 1], // CJK substring, trigram
      ['cafe societe', 1], // diacritic-insensitive
      ['uber den', 1],
      ['afe soci', 1], // diacritic-insensitive substring
      ['artist:velvet year:1990-1999', 1],
      ['genre:jazz', 1],
      ['zzzzqx', 0],
    ];
    const results = queries.map(([q, min]) => {
      const { value, ms } = timed(() => s.search(q));
      expect(value.trackTotal >= min, q).toBe(true);
      return { q, ms: Math.round(ms * 10) / 10, total: value.trackTotal };
    });
    const slowest = statements.slowest();
    console.log(results, 'slowest statement', slowest);
    for (const r of results) expect(r.ms, r.q).toBeLessThanOrEqual(50 * SCALE);
    // architecture.md §1: no single query on main over 16 ms at 50k tracks.
    expect(slowest.ms, slowest.sql).toBeLessThanOrEqual(16 * SCALE);
  });

  it('keeps every list query under 16 ms (architecture.md §1)', () => {
    const albums = s.albums();
    const artist = s.artists()[3];
    const timings: Record<string, number> = {
      albums: timed(() => s.albums()).ms,
      artists: timed(() => s.artists()).ms,
      genres: timed(() => s.genres()).ms,
      folders: timed(() => s.folders()).ms,
      genre: timed(() => s.list({ kind: 'genre', name: 'Rock' })).ms,
      root: timed(() => s.list({ kind: 'folder', rootId: 1, dir: '' })).ms,
      album: timed(() => s.album(albums[10]?.id ?? 0)).ms,
      artist: timed(() => s.artist(artist?.id ?? 0)).ms,
      artistTracks: timed(() => s.list({ kind: 'artist', id: artist?.id ?? 0 })).ms,
      rows: timed(() => s.rows(Array.from({ length: 100 }, (_, i) => i * 500 + 1))).ms,
    };
    for (const by of columnIds)
      for (const desc of [false, true])
        timings[`songs ${by}${desc ? ' desc' : ''}`] = timed(() =>
          s.list({ kind: 'all', sort: { by, desc } }),
        ).ms;
    // Grouped by album (ADR-422): the same covering scans, with album_id.
    for (const by of ['artist', 'album', 'track', 'year'] as const)
      for (const desc of [false, true])
        timings[`grouped ${by}${desc ? ' desc' : ''}`] = timed(() =>
          s.songsByAlbum({ by, desc }),
        ).ms;
    expect(s.list({ kind: 'all', sort: { by: 'title', desc: false } })).toHaveLength(50_000);
    console.log(Object.fromEntries(Object.entries(timings).map(([k, v]) => [k, v.toFixed(1)])));
    for (const [k, v] of Object.entries(timings)) expect(v, k).toBeLessThanOrEqual(16 * SCALE);
  });
});
