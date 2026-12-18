// Import sessions on a real SQLite database (phase-3 §3.1, testing.md §2): a file becomes a
// draft, the draft becomes sessions and playlists in the file's order with ghost rows for what
// the library lacks, an interrupted import resumes exactly where it stopped, and a playlist file
// full of paths and URLs makes no process start and no request go out (security.md threat 19).
// The parser utility runs in-process with the same message flow.
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { inProcessParser, songRecord as record } from '../../../tests/fixtures/imports';
import {
  csv,
  hostilePlaylists,
  m3u8,
  songs,
  spotifyPlaylists,
  textList,
  type Song,
} from '../../../tests/fixtures/playlists';
import type { EventPayload } from '../../shared/ipc/contract';
import type { Draft } from '../../shared/playlist-import';
import { err, ok } from '../../shared/result';
import { dispatch } from '../commands/dispatcher';
import { openDatabase } from '../db/database';
import { readsHere } from '../db/reader';
import { createPlaylists } from '../library/playlist-service';
import { PlaylistRepo } from '../library/playlists';
import { LibraryRepo } from '../library/repo';
import { createParser, type ParserChild } from './parser';
import { createImports, type ImportsDeps } from './sessions';

// Threat 19: nothing in an import may start a process. Any attempt fails the test.
const spawned = vi.hoisted(() => ({ count: 0 }));
vi.mock('node:child_process', () => {
  const refuse = (): never => {
    spawned.count++;
    throw new Error('an import must not start a process');
  };
  return { spawn: refuse, execFile: refuse, fork: refuse, exec: refuse, spawnSync: refuse };
});

interface Setup {
  db: Database.Database;
  dir: string;
  root: string;
  library: Song[];
  drafts: (Draft | null)[];
  notices: EventPayload<'app.notice'>[];
  repo: PlaylistRepo;
  imports: ReturnType<typeof createImports>;
  pick: (file: string | null) => void;
  /** Another app launch on the same database: a new service, as after a crash. */
  relaunch: (more?: Partial<ImportsDeps>) => ReturnType<typeof createImports>;
}

/** A library of `n` made-up songs under a real root folder. */
function setup(n = 12, more: Partial<ImportsDeps> = {}): Setup {
  // Native, as the app's own realpath: on Windows only it expands 8.3 names (C:\Users\RUNNER~1).
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nusic-imports-')));
  const root = join(dir, 'Music');
  mkdirSync(root);
  const opened = openDatabase({
    file: join(dir, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const db = opened.value.sqlite;
  db.prepare("INSERT INTO library_roots (path, mode) VALUES (?, 'watched')").run(root);
  const library = songs(n, 7);
  new LibraryRepo(db).applyBatch(1, library.map(record), 1);
  const drafts: (Draft | null)[] = [];
  const notices: EventPayload<'app.notice'>[] = [];
  let picked: string | null = null;
  const playlists = createPlaylists({
    sqlite: db,
    reads: readsHere(db),
    upNext: () => [],
    confirm: () => Promise.resolve(true),
    saveFile: () => Promise.resolve(null),
    pickFolder: () => Promise.resolve(null),
    notify: (x) => notices.push(x),
    onChanged: () => undefined,
    open: () => undefined,
  });
  const make = (extra: Partial<ImportsDeps> = {}): ReturnType<typeof createImports> =>
    createImports({
      sqlite: db,
      parse: createParser(inProcessParser, 20_000),
      pickFile: () => Promise.resolve(picked),
      createPlaylist: (name) => playlists.create(name),
      notify: (x) => notices.push(x),
      publishDraft: (d) => drafts.push(d),
      changed: () => undefined,
      playlistsChanged: () => undefined,
      open: () => undefined,
      ...more,
      ...extra,
    });
  return {
    db,
    dir,
    root,
    library,
    drafts,
    notices,
    repo: new PlaylistRepo(db),
    imports: make(),
    pick: (file) => {
      picked = file;
    },
    relaunch: make,
  };
}

const waitFor = (fn: () => void): Promise<void> =>
  vi.waitFor(fn, { timeout: 20_000, interval: 50 });

const command = async (id: string, args: unknown = {}): Promise<void> => {
  const r = await dispatch(id, args, 'menu');
  if (!r.ok) throw new Error(`${id}: ${r.error.code}`);
};

/** Picks `file`, reads it, and returns the draft the import view would show. */
async function choose(s: Setup, name: string, content: string | Buffer): Promise<Draft> {
  const file = join(s.dir, name);
  writeFileSync(file, content);
  s.pick(file);
  await command('import.chooseFile');
  const d = s.drafts.at(-1);
  if (!d) throw new Error(`no draft: ${JSON.stringify(s.notices.at(-1))}`);
  return d;
}

/** The playlist as its page shows it: a track's title, or a ghost's in brackets. */
function shown(s: Setup, playlistId: number): string[] {
  const p = s.repo.get(playlistId);
  if (!p) return [];
  const title = s.db.prepare('SELECT title FROM tracks WHERE id = ?').pluck();
  return p.trackIds.map((t, i) =>
    t === null ? `[${p.ghosts[i]?.title ?? '?'}]` : (title.get(t) as string),
  );
}

const sessionRows = (s: Setup) => s.imports.list();

describe('a CSV import', () => {
  it('becomes a playlist in the file’s order, with ghost rows for songs the library lacks', async () => {
    const s = setup();
    const strangers = songs(3, 99).map((x) => ({ ...x, artist: 'Nobody Known' }));
    const [a, b, c, d] = s.library;
    if (!a || !b || !c || !d) throw new Error('library');
    const order = [c, strangers[0], a, strangers[1], d, b, strangers[2]] as Song[];
    const draft = await choose(s, 'Road Trip.csv', csv(order));
    expect(draft).toMatchObject({
      source: 'Road Trip.csv',
      format: 'csv',
      lists: [{ name: 'Road Trip', count: 7 }],
    });
    expect(draft.csv?.mapping).toMatchObject({
      title: 1,
      artist: 2,
      album: 3,
      duration: 4,
      isrc: 5,
    });
    await command('import.start', { token: draft.token, mapping: draft.csv?.mapping });
    await s.imports.resume();
    const [row] = sessionRows(s);
    expect(row).toMatchObject({
      name: 'Road Trip',
      format: 'csv',
      status: 'done',
      total: 7,
      owned: 4,
      missing: 3,
      pending: 0,
    });
    expect(shown(s, row?.playlistId ?? 0)).toEqual(
      order.map((x, i) => ([1, 3, 6].includes(i) ? `[${x.title}]` : x.title)),
    );
    // Ghosts keep what the file said, for display and for 3.2's matcher.
    const p = s.repo.get(row?.playlistId ?? 0);
    expect(p?.ghosts[1]).toEqual({
      title: strangers[0]?.title,
      artists: ['Nobody Known'],
      album: strangers[0]?.album,
      durationMs: strangers[0]?.durationMs,
    });
    expect(p?.count).toBe(7);
  });

  it('uses the columns the user chose, and refuses a stale or missing draft', async () => {
    const s = setup();
    const [a] = s.library;
    const draft = await choose(s, 'x.csv', `Lied,Wer\n"${a?.title ?? ''}",${a?.artist ?? ''}\n`);
    expect(draft.csv?.mapping).toBeNull();
    expect((await dispatch('import.start', { token: draft.token }, 'menu')).ok).toBe(false);
    expect(
      (
        await dispatch(
          'import.start',
          {
            token: 'f'.repeat(32),
            mapping: { title: 0, artist: 1, album: null, duration: null, isrc: null },
          },
          'menu',
        )
      ).ok,
    ).toBe(false);
    await command('import.start', {
      token: draft.token,
      name: 'Mine',
      mapping: { title: 0, artist: 1, album: null, duration: null, isrc: null },
    });
    await s.imports.resume();
    expect(sessionRows(s)).toMatchObject([{ name: 'Mine', owned: 1, missing: 0 }]);
    expect(s.repo.list().map((p) => p.name)).toEqual(['Mine']);
  });
});

describe('other formats', () => {
  it('makes one session and playlist per playlist in a Spotify export, or the ones chosen', async () => {
    const s = setup();
    const lists = [
      { name: 'One', songs: s.library.slice(0, 3) },
      { name: 'Two', songs: s.library.slice(3, 5) },
      { name: 'Three', songs: s.library.slice(5, 6) },
    ];
    const draft = await choose(s, 'Playlist1.json', spotifyPlaylists(lists));
    expect(draft.lists).toEqual([
      { name: 'One', count: 3, skipped: 1 },
      { name: 'Two', count: 2, skipped: 1 },
      { name: 'Three', count: 1, skipped: 1 },
    ]);
    await command('import.start', { token: draft.token, lists: [0, 2] });
    await s.imports.resume();
    expect(sessionRows(s).map((r) => [r.name, r.total, r.owned])).toEqual([
      ['Three', 1, 1],
      ['One', 3, 3],
    ]);
  });

  it('takes a pasted list, and names its playlist', async () => {
    const s = setup();
    await command('import.pasteList', { text: textList(s.library.slice(0, 2)) });
    const draft = s.drafts.at(-1);
    expect(draft).toMatchObject({
      source: '',
      format: 'text',
      lists: [{ name: 'Pasted list', count: 2 }],
    });
    await command('import.start', { token: draft?.token });
    await s.imports.resume();
    expect(sessionRows(s)).toMatchObject([{ name: 'Pasted list', owned: 2 }]);
  });

  it('matches M3U paths relative to the file against the library’s own paths', async () => {
    const s = setup();
    const [a, b] = s.library;
    const draft = await choose(
      s,
      'mine.m3u8',
      [
        '#EXTM3U',
        `Music/${a?.artist ?? ''}/${a?.title ?? ''}.mp3`,
        pathToFileURL(join(s.root, `${b?.artist ?? ''}/${b?.title ?? ''}.mp3`)).href,
      ].join('\n'),
    );
    await command('import.start', { token: draft.token });
    await s.imports.resume();
    expect(sessionRows(s)).toMatchObject([{ owned: 2, missing: 0 }]);
  });

  // Windows file names can't hold control characters.
  it.skipIf(process.platform === 'win32')(
    'names the playlist after the file, without its control characters',
    async () => {
      const s = setup();
      const draft = await choose(s, 'Road\u0007 Trip\u001b.txt', textList(s.library.slice(0, 1)));
      expect(draft).toMatchObject({ source: 'Road Trip.txt', lists: [{ name: 'Road Trip' }] });
    },
  );

  it('says why a file could not be read', async () => {
    const s = setup();
    s.pick(join(s.dir, 'nope.csv'));
    expect((await dispatch('import.chooseFile', {}, 'menu')).ok).toBe(false);
    writeFileSync(join(s.dir, 'evil.xspf'), hostilePlaylists.xxe);
    s.pick(join(s.dir, 'evil.xspf'));
    const r = await dispatch('import.chooseFile', {}, 'menu');
    expect(r.ok ? null : r.error.code).toBe('IMPORT_FILE_MALFORMED');
    expect(s.notices.at(-1)).toMatchObject({
      level: 'error',
      messageKey: 'error.importFile.malformed',
    });
    s.pick(null);
    await command('import.chooseFile'); // canceled: nothing happens
    expect(s.drafts).toEqual([]);
  });

  it('reads a file named by `nusic --import`, and only from the command line (ADR-333)', async () => {
    const s = setup();
    const file = join(s.dir, 'cli.txt');
    writeFileSync(file, textList(s.library.slice(0, 2)));
    const code = async (args: unknown, origin: 'cli' | 'menu') => {
      const r = await dispatch('import.chooseFile', args, origin);
      return r.ok ? null : r.error.code;
    };
    expect(await code({ path: file }, 'menu')).toBe('CMD_FORBIDDEN');
    expect(s.drafts).toEqual([]);
    // Not a playlist file, not absolute, not a regular file.
    writeFileSync(join(s.dir, 'id_rsa'), 'secret');
    expect(await code({ path: join(s.dir, 'id_rsa') }, 'cli')).toBe('IMPORT_FILE_UNREADABLE');
    expect(await code({ path: 'cli.txt' }, 'cli')).toBe('IMPORT_FILE_UNREADABLE');
    mkdirSync(join(s.dir, 'dir.m3u'));
    expect(await code({ path: join(s.dir, 'dir.m3u') }, 'cli')).toBe('IMPORT_FILE_UNREADABLE');
    expect(s.drafts).toEqual([]);
    expect(await code({ path: file }, 'cli')).toBeNull();
    expect(s.drafts.at(-1)).toMatchObject({ source: 'cli.txt', lists: [{ name: 'cli' }] });
  });
});

describe('resuming', () => {
  it('matches an import started after a launch that had nothing to resume', async () => {
    const s = setup();
    await s.imports.resume(); // the launch: no sessions
    const draft = await choose(s, 'l.txt', textList(s.library.slice(0, 3)));
    await command('import.start', { token: draft.token });
    await waitFor(() => {
      expect(sessionRows(s)).toMatchObject([{ status: 'done', owned: 3 }]);
    });
  });

  it('an import interrupted mid-batch resumes exactly where it stopped', async () => {
    const order = (lib: Song[]): Song[] => [
      ...lib.slice(0, 5),
      ...songs(4, 50),
      ...lib.slice(5, 9),
    ];
    // The same import, uninterrupted, is what the resumed one must equal.
    const ref = setup(12, { batch: 3 });
    const refDraft = await choose(
      ref,
      'mix.m3u8',
      m3u8(
        'Mix',
        order(ref.library).map((song) => ({ song, location: `x/${song.title}.mp3` })),
      ),
    );
    await command('import.start', { token: refDraft.token });
    await ref.imports.resume();
    const expected = shown(ref, ref.imports.list()[0]?.playlistId ?? 0);

    let batches = 0;
    const s = setup(12, {
      batch: 3,
      inBatch: () => {
        if (++batches === 2) throw new Error('crash'); // inside the transaction: rolled back
      },
    });
    const draft = await choose(
      s,
      'mix.m3u8',
      m3u8(
        'Mix',
        order(s.library).map((song) => ({ song, location: `x/${song.title}.mp3` })),
      ),
    );
    await command('import.start', { token: draft.token });
    await s.imports.resume();
    const [stopped] = sessionRows(s);
    expect(stopped).toMatchObject({ status: 'matching', total: 13, pending: 10 });
    expect(shown(s, stopped?.playlistId ?? 0)).toEqual(expected.slice(0, 3));

    const again = s.relaunch();
    await again.resume();
    const [done] = again.list();
    expect(done).toMatchObject({ status: 'done', total: 13, pending: 0, owned: 9, missing: 4 });
    expect(shown(s, done?.playlistId ?? 0)).toEqual(expected);
    // Each entry was added once.
    expect(s.db.prepare('SELECT count(*) FROM playlist_items').pluck().get()).toBe(13);
  });

  it('saves a file’s playlists all together or not at all', async () => {
    let made = 0;
    let db: Database.Database | null = null;
    const s = setup(12, {
      createPlaylist: (name) => {
        if (++made === 2) throw new Error('crash'); // between the first and second playlist
        const row = db
          ?.prepare("INSERT INTO playlists (name, kind) VALUES (?, 'manual')")
          .run(name);
        return Number(row?.lastInsertRowid);
      },
    });
    db = s.db;
    const lists = [
      { name: 'One', songs: s.library.slice(0, 3) },
      { name: 'Two', songs: s.library.slice(3, 5) },
    ];
    const draft = await choose(s, 'Playlist1.json', spotifyPlaylists(lists));
    expect((await dispatch('import.start', { token: draft.token }, 'menu')).ok).toBe(false);
    expect(sessionRows(s)).toEqual([]);
    expect(s.db.prepare('SELECT count(*) FROM import_items').pluck().get()).toBe(0);
    expect(s.db.prepare('SELECT count(*) FROM playlists').pluck().get()).toBe(0);
    // The draft is still there to try again.
    expect(s.imports.draft()?.token).toBe(draft.token);
  });

  it('stops an import whose playlist was deleted', async () => {
    const s = setup(12, { batch: 2 });
    const draft = await choose(s, 'l.txt', textList(s.library));
    s.db.exec('PRAGMA foreign_keys = ON');
    await command('import.start', { token: draft.token });
    const [row] = sessionRows(s);
    s.db.prepare('DELETE FROM playlists WHERE id = ?').run(row?.playlistId);
    await s.imports.resume();
    expect(sessionRows(s)).toMatchObject([{ status: 'canceled', playlistId: null }]);
  });
});

// src/main/import may import neither node:child_process nor any network module (eslint.config.js),
// so these checks are the runtime half; the E2E test counts requests on a real local server.
describe('threat 19: entries are only matched, never opened or fetched', () => {
  it('starts no process, sends no request and adds no file to the library', async () => {
    const s = setup();
    const before = s.db.prepare('SELECT count(*) FROM tracks').pluck().get();
    const outside = join(s.dir, 'outside.mp3');
    writeFileSync(outside, Buffer.alloc(2048));
    const url = 'http://127.0.0.1:9/a.mp3';
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const draft = await choose(
      s,
      'outside.m3u8',
      hostilePlaylists.outsideM3u(outside, pathToFileURL(outside).href, url),
    );
    await command('import.start', { token: draft.token });
    await s.imports.resume();
    expect(sessionRows(s)).toMatchObject([{ total: 6, owned: 0, missing: 6 }]);
    expect(s.db.prepare('SELECT count(*) FROM tracks').pluck().get()).toBe(before);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(spawned.count).toBe(0);
    fetchSpy.mockRestore();
  });
});

// 3.2: the songs an import lacks are looked for through the injected search (youtube.test.ts
// runs the real one); here only how the sessions wait, stop and carry on.
describe('looking on YouTube', () => {
  it('waits out a site asking to slow down, stops when yt-dlp is missing, and skips no-artist rows', async () => {
    const s = setup(2);
    let answer = (): ReturnType<NonNullable<ImportsDeps['search']>> =>
      Promise.resolve(err('RATE_LIMITED', 'error.download.rateLimited'));
    const asked: string[] = [];
    const imports = s.relaunch({
      search: (q) => {
        asked.push(q);
        const a = answer();
        answer = () => Promise.resolve(ok([]));
        return a;
      },
      retryMs: 10,
    });
    const draft = await choose(
      s,
      'x.csv',
      'Lied,Wer,Dauer\r\nSong of Rain,Nobody Known,3:20\r\nIntro,,0:40\r\n',
    );
    const mapping = { title: 0, artist: 1, album: null, duration: 2, isrc: null };
    await command('import.start', { token: draft.token, mapping, search: true });
    await imports.resume();
    // Retried whole after the wait: Q1 and Q2 (no ISRC, no album). "Intro" names nobody.
    expect(asked).toEqual([
      'Nobody Known song of rain "provided to youtube by"',
      'Nobody Known song of rain "provided to youtube by"',
      'song of rain Nobody Known',
    ]);
    expect(sessionRows(s)).toMatchObject([{ status: 'done', missing: 2, pending: 0 }]);

    answer = () => Promise.resolve(err('TOOL_MISSING', 'error.download.toolMissing'));
    const again = await choose(s, 'y.csv', 'Lied,Wer\r\nSong of Snow,Nobody Known\r\n');
    await command('import.start', {
      token: again.token,
      mapping: { ...mapping, duration: null },
      search: true,
    });
    // Stopped, it waits with a notice until something asks it to carry on (yt-dlp arriving).
    await waitFor(() => {
      expect(s.notices.at(-1)?.messageKey).toBe('notice.import.needsYtdlp');
    });
    expect(sessionRows(s)[0]).toMatchObject({ status: 'searching', pending: 1 });
    await imports.search();
    expect(sessionRows(s)[0]).toMatchObject({ status: 'done', missing: 1, pending: 0 });
  });
});

describe('a search that keeps failing', () => {
  it('gives up on that item after three tries and goes on with the rest', async () => {
    const s = setup(2);
    const asked: string[] = [];
    const imports = s.relaunch({
      search: (q) => {
        asked.push(q);
        return Promise.resolve(
          q.includes('song of rain') ? err('TIMEOUT', 'error.download.timeout') : ok([]),
        );
      },
      retryMs: 5,
    });
    const draft = await choose(
      s,
      'z.csv',
      'Lied,Wer\r\nSong of Rain,Nobody Known\r\nSong of Snow,Nobody Known\r\n',
    );
    const mapping = { title: 0, artist: 1, album: null, duration: null, isrc: null };
    await command('import.start', { token: draft.token, mapping, search: true });
    await imports.resume();
    expect(asked.filter((q) => q.includes('song of rain'))).toHaveLength(3);
    expect(asked.filter((q) => q.includes('song of snow'))).toHaveLength(2);
    expect(sessionRows(s)[0]).toMatchObject({ status: 'done', missing: 2, pending: 0 });
  });
});

describe('the parser process', () => {
  const scripted =
    (answer: (events: EventEmitter) => void) => (): ParserChild & { killed: number } => {
      const events = new EventEmitter();
      const child = {
        killed: 0,
        postMessage: () => {
          answer(events);
        },
        on(event: 'message' | 'exit', listener: (x: never) => void) {
          events.on(event, listener as (x: unknown) => void);
          return events;
        },
        kill: () => {
          child.killed++;
          return true;
        },
      };
      return child;
    };

  it('is killed after a timeout, a crash or a malformed answer', async () => {
    const silent = createParser(
      scripted(() => undefined),
      50,
    );
    expect(await silent({ text: 'x' })).toMatchObject({
      ok: false,
      error: { code: 'IMPORT_FILE_TIMEOUT' },
    });
    const crash = createParser(scripted((e) => setImmediate(() => e.emit('exit', 1))));
    expect(await crash({ text: 'x' })).toMatchObject({
      ok: false,
      error: { code: 'IMPORT_FILE_FAILED' },
    });
    const liar = createParser(
      scripted((e) =>
        setImmediate(() =>
          e.emit('message', {
            ok: true,
            value: { format: 'text', lists: [{ name: 'x', items: 'nope' }] },
          }),
        ),
      ),
    );
    expect(await liar({ text: 'x' })).toMatchObject({
      ok: false,
      error: { code: 'IMPORT_FILE_FAILED' },
    });
  });
});
