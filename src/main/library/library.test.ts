// Integration: scanner core → orchestrator → repository on a real SQLite database
// (testing.md §2). The utility process is replaced by an in-process fake with the same
// message flow, including crashes.
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { id3v24, type Id3Tags } from '../../../scripts/lib/id3';
import { ART_SIZES, type CoverResult } from '../../shared/covers';
import type { ScanJob } from '../../shared/scanner-protocol';
import { readFile, runJob } from '../../utility/scan-core';
import { openDatabase } from '../db/database';
import { Covers } from './covers';
import { LibraryRepo } from './repo';
import { Roots } from './roots';
import { Scanner, type ScanProgress, type ScannerChild, type ScannerDeps } from './scan';

const audio = join(import.meta.dirname, '../../../tests/fixtures/generated/audio');
const hostile = join(import.meta.dirname, '../../../tests/fixtures/generated/hostile');

/** The MPEG frames of a generated fixture, without its tags. */
function mpegBody(): Buffer {
  const b = readFileSync(join(audio, 'sine-cbr.mp3'));
  const tagged = b.subarray(0, 3).toString('latin1') === 'ID3';
  const start = tagged
    ? 10 + (((b[6] ?? 0) << 21) | ((b[7] ?? 0) << 14) | ((b[8] ?? 0) << 7) | (b[9] ?? 0))
    : 0;
  const end = b.subarray(-128, -125).toString('latin1') === 'TAG' ? b.length - 128 : b.length;
  return b.subarray(start, end);
}
const body = mpegBody();
const mp3 = (tags: Id3Tags): Buffer => Buffer.concat([id3v24(tags), body]);

/** A scanner that sends these messages, one every `everyMs`, whatever job it gets. */
function scripted(steps: unknown[], everyMs = 0): () => ScannerChild {
  return () => {
    const ee = new EventEmitter();
    let timer: NodeJS.Timeout | undefined;
    const send = (i: number): void => {
      timer = setTimeout(() => {
        if (i >= steps.length) return;
        ee.emit('message', steps[i]);
        send(i + 1);
      }, everyMs);
    };
    return {
      postMessage: () => {
        send(0);
      },
      on: (event: string, listener: (arg: never) => void) =>
        ee.on(event, listener as (a: unknown) => void),
      kill: () => {
        clearTimeout(timer);
        setImmediate(() => ee.emit('exit', 0));
        return true;
      },
    };
  };
}

/** `onlyPass` 2 crashes only while reading the file's cover. */
function fakeSpawn(crashOn?: string, onlyPass?: 2): () => ScannerChild {
  return () => {
    const ee = new EventEmitter();
    let dead = false;
    const die = (code: number): void => {
      if (dead) return;
      dead = true;
      setImmediate(() => ee.emit('exit', code));
    };
    const child: ScannerChild = {
      postMessage: (job: ScanJob) => {
        void runJob(structuredClone(job), (message) => {
          if (dead) return;
          const m = structuredClone(message); // cloned now, as postMessage does
          setImmediate(() => ee.emit('message', m));
          if (
            m.t === 'file' &&
            m.rel === crashOn &&
            (onlyPass === undefined || m.pass === onlyPass)
          )
            die(1);
        });
      },
      on: (event: string, listener: (arg: never) => void) =>
        ee.on(event, listener as (a: unknown) => void),
      kill: () => {
        die(0);
        return true;
      },
    };
    return child;
  };
}

interface Env {
  dir: string;
  root: string;
  sqlite: Database.Database;
  repo: LibraryRepo;
  roots: Roots;
  rootId: number;
  scan(crashOn?: string): ReturnType<Scanner['enqueue']>;
  track(rel: string): Record<string, unknown> | undefined;
  changes(): number;
}

/** A cover store whose thumbnails never finish, so it writes nothing after storing originals. */
const idleCovers = (sqlite: Database.Database, dir: string): Covers =>
  new Covers({
    sqlite,
    dir: join(dir, 'covers'),
    decode: () => new Promise<CoverResult>(() => undefined),
    onChanged: () => undefined,
  });

async function setup(): Promise<Env> {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nusic-lib-'))); // long name, as roots store it
  const root = join(dir, 'Music');
  mkdirSync(join(root, 'Album A'), { recursive: true });
  mkdirSync(join(root, 'Comp'), { recursive: true });
  mkdirSync(join(root, 'Odd'), { recursive: true });
  writeFileSync(
    join(root, 'Album A/01.mp3'),
    mp3({
      title: 'Café Song',
      artist: 'Ann feat. Bob & Cy',
      album: 'First',
      albumArtist: 'Ann',
      track: '1/2',
      disc: '1/1',
      year: '2001',
      genre: 'Pop',
    }),
  );
  writeFileSync(
    join(root, 'Album A/02.mp3'),
    mp3({ title: 'Second', artist: 'Ann', album: 'First', albumArtist: 'Ann', track: '2/2' }),
  );
  writeFileSync(
    join(root, 'Comp/01.mp3'),
    mp3({ title: '東京の夜', artist: 'Dee', album: 'Hits', compilation: true }),
  );
  writeFileSync(
    join(root, 'Comp/02.mp3'),
    mp3({ title: 'Other', artist: 'Eve', album: 'Hits', compilation: true }),
  );
  copyFileSync(join(audio, 'sine.flac'), join(root, 'Odd/sine.flac'));
  writeFileSync(join(root, 'Odd/untagged.mp3'), body);
  writeFileSync(join(root, 'Odd/old.wma'), 'not really wma');
  copyFileSync(join(hostile, 'playlist-as-audio.mp3'), join(root, 'Odd/playlist.mp3'));
  writeFileSync(join(root, 'Odd/cover.jpg'), 'ignored: not audio');

  const opened = openDatabase({
    file: join(dir, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const { sqlite } = opened.value;
  const repo = new LibraryRepo(sqlite);
  const roots = new Roots(sqlite);
  const added = await roots.add(root, 'watched', 1);
  if (!added.ok) throw new Error(added.error.code);
  let crash: string | undefined;
  const scanner = new Scanner({
    sqlite,
    repo,
    spawn: () => fakeSpawn(crash)(),
    rootPath: (id) => roots.get(id)?.path ?? null,
    onProgress: () => undefined,
    onChanged: () => undefined,
    covers: idleCovers(sqlite, dir),
    backoffMs: 1,
  });
  return {
    dir,
    root,
    sqlite,
    repo,
    roots,
    rootId: added.value.id,
    scan: (crashOn) => {
      crash = crashOn;
      return scanner.enqueue(added.value.id);
    },
    track: (rel) =>
      sqlite.prepare('SELECT * FROM tracks WHERE rel_path = ?').get(rel) as
        Record<string, unknown> | undefined,
    changes: () => sqlite.prepare('SELECT total_changes()').pluck().get() as number,
  };
}

const issues = (sqlite: Database.Database): Record<string, string> =>
  Object.fromEntries(
    (
      sqlite.prepare('SELECT rel_path, reason FROM scan_issues ORDER BY rel_path').all() as {
        rel_path: string;
        reason: string;
      }[]
    ).map((r) => [r.rel_path, r.reason]),
  );

describe('library scan', () => {
  let env: Env;
  beforeEach(async () => {
    env = await setup();
  });

  it('indexes tags, splits artists, groups albums and fills the search indexes', async () => {
    const s = await env.scan();
    expect(s).toMatchObject({ total: 8, added: 6, failed: 2, reachable: true });
    const { sqlite } = env;
    const cafe = env.track('Album A/01.mp3');
    expect(cafe).toMatchObject({
      title: 'Café Song',
      sort_key: 'cafe song',
      track_no: 1,
      year: 2001,
    });
    expect(env.track('Odd/untagged.mp3')).toMatchObject({ title: 'untagged' });
    const credits = sqlite
      .prepare(
        `SELECT a.name, ta.role FROM track_artists ta JOIN artists a ON a.id = ta.artist_id
         WHERE ta.track_id = ? ORDER BY ta.position`,
      )
      .all(cafe?.id);
    expect(credits).toEqual([
      { name: 'Ann', role: 'primary' },
      { name: 'Bob', role: 'featured' },
      { name: 'Cy', role: 'featured' },
    ]);
    const albums = sqlite
      .prepare(
        `SELECT al.title, ar.name AS artist, al.is_compilation AS comp FROM albums al
         LEFT JOIN artists ar ON ar.id = al.album_artist_id ORDER BY al.title`,
      )
      .all();
    expect(albums).toEqual([
      { title: 'First', artist: 'Ann', comp: 0 },
      { title: 'Fixtures', artist: 'Nusic Test Tones', comp: 0 },
      { title: 'Hits', artist: 'Various Artists', comp: 1 },
    ]);
    const match = (q: string): unknown[] =>
      sqlite.prepare('SELECT rowid FROM tracks_fts WHERE tracks_fts MATCH ?').pluck().all(q);
    expect(match('cafe')).toEqual([cafe?.id]);
    expect(match('bob')).toEqual([cafe?.id]);
    const tri = sqlite
      .prepare('SELECT rowid FROM tracks_tri WHERE tracks_tri MATCH ?')
      .pluck()
      .all('"東京の"');
    expect(tri).toEqual([env.track('Comp/01.mp3')?.id]);
    const names = sqlite.prepare("SELECT name FROM names_fts WHERE names_fts MATCH 'hits'").pluck();
    expect(names.all()).toEqual(['Hits']);
  });

  it('lists files it could not import, with a reason, and skips them when unchanged', async () => {
    await env.scan();
    expect(issues(env.sqlite)).toEqual({
      'Odd/old.wma': 'unsupported',
      'Odd/playlist.mp3': 'not_audio',
    });
    const before = env.changes();
    expect((await env.scan())?.changes).toBe(0);
    expect(env.changes()).toBe(before);
  });

  it('touches no rows when rescanning an unchanged library, within the mtime tolerance', async () => {
    await env.scan();
    const file = join(env.root, 'Album A/02.mp3');
    const t = new Date(Date.now() - 60_000);
    utimesSync(file, t, t);
    await env.scan();
    utimesSync(file, t, new Date(t.getTime() + 1500));
    const before = env.changes();
    const s = await env.scan();
    expect(s).toMatchObject({ added: 0, updated: 0, moved: 0, missing: 0, changes: 0 });
    expect(env.changes()).toBe(before);
  });

  it('re-reads a changed file in place, keeping its ID', async () => {
    await env.scan();
    const id = env.track('Album A/02.mp3')?.id;
    writeFileSync(
      join(env.root, 'Album A/02.mp3'),
      mp3({ title: 'Second (Remastered)', artist: 'Ann', album: 'First', albumArtist: 'Ann' }),
    );
    expect(await env.scan()).toMatchObject({ updated: 1, added: 0 });
    expect(env.track('Album A/02.mp3')).toMatchObject({ id, title: 'Second (Remastered)' });
  });

  it('keeps tag and .lrc lyrics, indexes their words, and follows the .lrc (ADR-281)', async () => {
    const { sqlite } = env;
    writeFileSync(
      join(env.root, 'Album A/02.mp3'),
      mp3({ title: 'Second', artist: 'Ann', album: 'First', lyrics: 'Plain words here' }),
    );
    writeFileSync(join(env.root, 'Album A/02.lrc'), '[00:01.00]Synced from the side\n');
    await env.scan();
    const id = env.track('Album A/02.mp3')?.id as number;
    const rows = () =>
      sqlite
        .prepare('SELECT source, synced FROM track_lyrics WHERE track_id = ? ORDER BY source')
        .all(id);
    const words = () =>
      sqlite.prepare('SELECT text FROM lyrics_fts WHERE rowid = ?').pluck().get(id) as
        string | undefined;
    expect(rows()).toEqual([
      { source: 'lrc', synced: 1 },
      { source: 'tag', synced: 0 },
    ]);
    expect(words()).toBe('Plain words here\nSynced from the side');
    expect(env.track('Album A/02.mp3')).toMatchObject({ has_lyrics: 1, has_synced_lyrics: 1 });
    // Other tracks have no lyrics and no index rows.
    expect(sqlite.prepare('SELECT count(*) FROM lyrics_fts').pluck().get()).toBe(1);

    // An LRCLIB answer stays when the .lrc goes; the .lrc's own row goes with it.
    sqlite
      .prepare(
        `INSERT INTO track_lyrics (track_id, source, synced, lines_json, at)
         VALUES (?, 'lrclib', 0, '[{"ms":null,"text":"Fetched"}]', 1)`,
      )
      .run(id);
    rmSync(join(env.root, 'Album A/02.lrc'));
    expect(await env.scan()).toMatchObject({ updated: 1 });
    expect(rows()).toEqual([
      { source: 'lrclib', synced: 0 },
      { source: 'tag', synced: 0 },
    ]);
    expect(words()).toBe('Plain words here\nFetched');
    expect(env.track('Album A/02.mp3')).toMatchObject({ has_lyrics: 1, has_synced_lyrics: 0 });
    expect(await env.scan()).toMatchObject({ updated: 0, changes: 0 });
  });

  it('keeps stats and playlist membership when a file moves', async () => {
    await env.scan();
    const { sqlite } = env;
    const before = env.track('Album A/01.mp3');
    sqlite.prepare('UPDATE tracks SET play_count = 7, loved = 1 WHERE id = ?').run(before?.id);
    const pl = sqlite
      .prepare("INSERT INTO playlists (name, kind) VALUES ('Mix', 'manual')")
      .run().lastInsertRowid;
    sqlite
      .prepare('INSERT INTO playlist_items (playlist_id, track_id, position) VALUES (?, ?, 1)')
      .run(pl, before?.id);

    mkdirSync(join(env.root, 'Moved'));
    renameSync(join(env.root, 'Album A/01.mp3'), join(env.root, 'Moved/renamed.mp3'));
    expect(await env.scan()).toMatchObject({ moved: 1, added: 0, missing: 1 });
    expect(env.track('Album A/01.mp3')).toBeUndefined();
    expect(env.track('Moved/renamed.mp3')).toMatchObject({
      id: before?.id,
      play_count: 7,
      loved: 1,
      missing_since: null,
    });
    expect(
      sqlite.prepare('SELECT track_id FROM playlist_items WHERE playlist_id = ?').pluck().get(pl),
    ).toBe(before?.id);
  });

  it('marks vanished files missing without losing play counts, and restores them', async () => {
    await env.scan();
    const id = env.track('Comp/02.mp3')?.id;
    env.sqlite.prepare('UPDATE tracks SET play_count = 3 WHERE id = ?').run(id);
    const aside = join(env.dir, 'aside.mp3');
    renameSync(join(env.root, 'Comp/02.mp3'), aside);
    expect(await env.scan()).toMatchObject({ missing: 1 });
    expect(env.track('Comp/02.mp3')).toMatchObject({ id, play_count: 3 });
    expect(env.track('Comp/02.mp3')?.missing_since).toEqual(expect.any(Number));
    renameSync(aside, join(env.root, 'Comp/02.mp3'));
    await env.scan();
    expect(env.track('Comp/02.mp3')).toMatchObject({ id, play_count: 3, missing_since: null });
  });

  it('treats an unreachable root as missing files, never as deleted ones', async () => {
    await env.scan();
    env.sqlite.prepare('UPDATE tracks SET play_count = 2').run();
    renameSync(env.root, `${env.root}-unplugged`);
    const s = await env.scan();
    expect(s).toMatchObject({ reachable: false, missing: 6 });
    const rows = env.sqlite
      .prepare('SELECT count(*) FROM tracks WHERE missing_since IS NOT NULL AND play_count = 2')
      .pluck()
      .get();
    expect(rows).toBe(6);
    renameSync(`${env.root}-unplugged`, env.root);
    await env.scan();
    expect(
      env.sqlite.prepare('SELECT count(*) FROM tracks WHERE missing_since IS NULL').pluck().get(),
    ).toBe(6);
  });

  it('removing a root keeps play counts; adding it again brings the tracks back', async () => {
    await env.scan();
    const { sqlite, roots, repo, rootId } = env;
    sqlite.prepare('UPDATE tracks SET play_count = 5').run();
    expect(roots.remove(rootId, 2)).toBe(true);
    repo.retireRoot(rootId, 2);
    expect(roots.active()).toEqual([]);
    expect(roots.resolveTrack(String(env.track('Comp/01.mp3')?.id))).toBeNull();
    expect(
      sqlite
        .prepare('SELECT count(*) FROM tracks WHERE missing_since = 2 AND play_count = 5')
        .pluck()
        .get(),
    ).toBe(6);
    expect(issues(sqlite)).toEqual({});

    const again = await roots.add(env.root, 'watched', 3);
    expect(again.ok && again.value.id).toBe(rootId);
    await env.scan();
    expect(
      sqlite
        .prepare('SELECT count(*) FROM tracks WHERE missing_since IS NULL AND play_count = 5')
        .pluck()
        .get(),
    ).toBe(6);
  });

  it('skips a file that crashes the scanner twice and lists it', async () => {
    const s = await env.scan('Comp/01.mp3');
    expect(s).toMatchObject({ added: 5 });
    expect(issues(env.sqlite)['Comp/01.mp3']).toBe('crashed');
    expect(env.track('Comp/01.mp3')).toBeUndefined();
    // Once listed, an unchanged file is not tried again.
    expect((await env.scan('Comp/01.mp3'))?.changes).toBe(0);
  });

  it('serves tracks by ID from active roots only', async () => {
    await env.scan();
    const t = env.track('Album A/02.mp3');
    expect(env.roots.resolveTrack(String(t?.id))).toEqual({
      path: join(env.root, 'Album A', '02.mp3'),
      root: env.root,
    });
    expect(env.roots.resolveTrack('999999')).toBeNull();
    expect(env.roots.resolveTrack('1 OR 1')).toBeNull();
  });

  describe('with its own scanner', () => {
    const make = (deps: Partial<ScannerDeps>): Scanner =>
      new Scanner({
        sqlite: env.sqlite,
        repo: env.repo,
        spawn: fakeSpawn(),
        rootPath: (id) => env.roots.get(id)?.path ?? null,
        onProgress: () => undefined,
        onChanged: () => undefined,
        covers: idleCovers(env.sqlite, env.dir),
        backoffMs: 1,
        ...deps,
      });
    const present = (): unknown =>
      env.sqlite.prepare('SELECT count(*) FROM tracks WHERE missing_since IS NULL').pluck().get();
    const walking = (dirs: (i: number) => number): unknown[] => [
      ...Array.from({ length: 10 }, (_, i) => ({ t: 'walking', dirs: dirs(i) })),
      { t: 'walked', reachable: true, vanished: [], total: 0, toParse: 0 },
      { t: 'done' },
    ];

    it('writes nothing more once its root is removed mid-scan', async () => {
      const { roots, repo, rootId } = env;
      const scanner = make({
        onProgress: (p: ScanProgress) => {
          if (p.phase !== 'parsing' || p.done > 0) return;
          roots.remove(rootId, 2);
          scanner.cancel(rootId);
          repo.retireRoot(rootId, 2);
        },
      });
      expect(await scanner.enqueue(rootId)).toBeNull();
      expect(present()).toBe(0);
      expect(issues(env.sqlite)).toEqual({});
    });

    it('lets a slow walk finish, and restarts a stuck one', async () => {
      const slow = vi.fn(
        scripted(
          walking((i) => i + 1),
          20,
        ),
      );
      expect(await make({ spawn: slow, hangMs: 60 }).enqueue(env.rootId)).not.toBeNull();
      expect(slow).toHaveBeenCalledTimes(1);

      const stuck = vi.fn(
        scripted(
          walking(() => 1),
          20,
        ),
      );
      const scanner = make({ spawn: stuck, hangMs: 60 });
      expect(await scanner.enqueue(env.rootId)).toBeNull();
      expect(stuck).toHaveBeenCalledTimes(5); // the first try and 4 restarts
      expect(scanner.failed.has(env.rootId)).toBe(true);
    });

    describe('covers (pass 2)', () => {
      const webp = new Uint8Array(readFileSync(join(audio, 'cover.webp')));
      const jpg = readFileSync(join(audio, 'cover.jpg'));
      const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
      const decode = (hash: string): Promise<CoverResult> =>
        Promise.resolve({
          hash,
          ok: true,
          width: 1,
          height: 1,
          thumbs: ART_SIZES.map((size) => ({ size, bytes: webp })),
        });
      let covers: Covers;
      let dir: string;
      beforeEach(() => {
        dir = join(env.dir, 'covers');
        covers = new Covers({ sqlite: env.sqlite, dir, decode, onChanged: () => undefined });
        writeFileSync(join(env.root, 'Album A/folder.jpg'), jpg);
      });
      const cover = (rel: string): unknown => env.track(rel)?.cover_hash;
      const albumCover = (title: string): unknown =>
        env.sqlite.prepare('SELECT cover_hash FROM albums WHERE title = ?').pluck().get(title);
      const settle = (n: number): Promise<void> =>
        vi.waitFor(
          () => {
            expect(covers.counts()).toEqual({ ready: n, pending: 0, failed: 0 });
          },
          { timeout: 20_000, interval: 50 },
        );

      it("stores covers from tags and folders; albums take their first track's", async () => {
        await make({ covers }).enqueue(env.rootId);
        await settle(2); // the folder JPEG and the FLAC's embedded PNG
        expect(cover('Album A/01.mp3')).toBe(sha(jpg));
        expect(cover('Album A/02.mp3')).toBe(sha(jpg));
        expect(albumCover('First')).toBe(sha(jpg));
        expect(cover('Odd/sine.flac')).toMatch(/^[0-9a-f]{64}$/);
        expect(albumCover('Fixtures')).toBe(cover('Odd/sine.flac'));
        expect(cover('Comp/01.mp3')).toBeNull();
        expect(albumCover('Hits')).toBeNull();
        expect(new Uint8Array(readFileSync(join(dir, sha(jpg))))).toEqual(new Uint8Array(jpg));
        // An unchanged rescan reads no covers and writes nothing.
        const before = env.changes();
        expect((await make({ covers }).enqueue(env.rootId))?.changes).toBe(0);
        expect(env.changes()).toBe(before);
      });

      it('picks up a changed folder image and prunes the old cover with its files', async () => {
        await make({ covers }).enqueue(env.rootId);
        await settle(2);
        writeFileSync(join(env.root, 'Album A/folder.jpg'), webp); // a WebP named .jpg is fine
        await make({ covers }).enqueue(env.rootId);
        await settle(2);
        expect(cover('Album A/01.mp3')).toBe(sha(webp));
        expect(albumCover('First')).toBe(sha(webp));
        expect(covers.hashes()).not.toContain(sha(jpg));
        expect(existsSync(join(dir, sha(jpg)))).toBe(false);
        expect(existsSync(join(dir, `${sha(jpg)}.256.webp`))).toBe(false);
      });

      it('tries a cover again on the next scan when its bytes never got stored', async () => {
        vi.spyOn(covers, 'store').mockResolvedValueOnce(undefined);
        await make({ covers }).enqueue(env.rootId);
        expect(env.track('Album A/01.mp3')).toMatchObject({ art_sig: null, cover_hash: null });
        await make({ covers }).enqueue(env.rootId);
        await settle(2);
        expect(cover('Album A/01.mp3')).toBe(sha(jpg));
      });

      it('leaves a track whose cover crashes the scanner twice without one, and keeps it', async () => {
        const scanner = make({ covers, spawn: fakeSpawn('Album A/01.mp3', 2) });
        expect(await scanner.enqueue(env.rootId)).not.toBeNull();
        expect(env.track('Album A/01.mp3')).toMatchObject({
          art_sig: 'crashed',
          cover_hash: null,
          scan_error: null,
        });
        expect(cover('Album A/02.mp3')).toBe(sha(jpg));
        expect(issues(env.sqlite)['Album A/01.mp3']).toBeUndefined();
        // Not tried again while the file is unchanged.
        await settle(2);
        expect((await scanner.enqueue(env.rootId))?.changes).toBe(0);
      });
    });

    it('never stores a track the walk could not have returned', async () => {
      const abs = join(env.root, 'Album A/01.mp3');
      const good = await readFile({ rel: 'Album A/01.mp3', abs, size: 1, mtimeMs: 1 });
      const records = ['notes.txt', '.private/a.mp3', 'old.wma', 'Album A/01.mp3'].map((rel) => ({
        ...good,
        rel,
      }));
      const spawn = scripted([
        { t: 'walked', reachable: true, vanished: [], total: 4, toParse: 4 },
        { t: 'batch', records },
        { t: 'done' },
      ]);
      expect(await make({ spawn }).enqueue(env.rootId)).toMatchObject({ added: 1 });
      expect(env.sqlite.prepare('SELECT rel_path FROM tracks').pluck().all()).toEqual([
        'Album A/01.mp3',
      ]);
    });
  });
});
