// Listening-history import on a real SQLite database (phase-3 §3.7, ADR-450 to ADR-457): export
// files and a folder of them become labelled plays matched to library songs, plays already in the
// history are left out, an import is undone or removed whole, unmatched plays find songs added
// later, a quit part-way leaves nothing behind, and Last.fm's scrobbles are read through 4.9's
// client at 3.5's pace from a fake server. Nothing is ever scrobbled; nothing reaches a real host.
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extendedRow, listenLine } from '../../../tests/fixtures/history';
import { songRecord } from '../../../tests/fixtures/imports';
import { songs, type Song } from '../../../tests/fixtures/playlists';
import { HistoryFileSchema, type HistoryState } from '../../shared/history';
import type { EventPayload } from '../../shared/ipc/contract';
import { dispatch } from '../commands/dispatcher';
import { openDatabase } from '../db/database';
import { createChildJob, type ParserChild } from '../import/parser';
import { createStats } from '../library/stats';
import { LibraryRepo } from '../library/repo';
import { registerUndo, UndoLog } from '../library/undo';
import { createNetClient } from '../net/client';
import { sign } from '../scrobble/lastfm';
import { createSources, SPACING_MS } from '../sources/service';
import { runHistoryJob } from './files';
import { createHistory, SAME_PLAY_MS, type History } from './service';

const LASTFM = {
  apiKey: 'a'.repeat(32),
  secret: 'b'.repeat(32),
  session: 'c'.repeat(32),
  user: 'night_owl',
};
const MBID = '0f0e0d0c-0b0a-4908-8706-050403020100';
const DAY = 86_400_000;
const T0 = Date.UTC(2024, 2, 1, 20);

const waitFor = (fn: () => void): Promise<void> =>
  vi.waitFor(fn, { timeout: 20_000, interval: 50 });

/** The parser utility, in-process: the same messages, the same validation. */
function inProcess(): ParserChild<{ history: string }> {
  const events = new EventEmitter();
  return {
    postMessage(job) {
      void runHistoryJob(job.history).then((r) => events.emit('message', r));
    },
    on(event: 'message' | 'exit', listener: (x: never) => void) {
      events.on(event, listener as (x: unknown) => void);
      return events;
    },
    kill: () => true,
  };
}

interface Scrobble {
  uts: number;
  name: string;
  artist: string;
  mbid?: string;
}

describe('listening-history import', () => {
  let dir: string;
  let db: Database.Database;
  let library: Song[];
  let clock: number;
  let chosen: string[] | null;
  let answer: boolean;
  let connected: boolean;
  /** Which Last.fm account is connected. */
  let account: string;
  /** What goes wrong with page 2 of a Last.fm read, in turn: a server error, an empty page. */
  let hiccups: ('down' | 'empty')[];
  let notices: EventPayload<'app.notice'>[];
  let states: HistoryState[];
  let scrobbles: Scrobble[];
  let sent: { at: number; form: URLSearchParams }[];
  let gate: Promise<void> | null;
  let h: History;

  const make = (): History => {
    const http = createNetClient({
      transport: async (req) => {
        const form = new URLSearchParams(req.body ? new TextDecoder().decode(req.body) : '');
        sent.push({ at: clock, form });
        if (gate) await gate;
        const hiccup = form.get('page') === '2' ? hiccups.shift() : undefined;
        if (hiccup === 'down') return { status: 503, headers: {}, body: (async function* () {})() };
        const body = lastfmAnswer(form);
        if (hiccup === 'empty') Object.assign(body.recenttracks as object, { track: [] });
        return {
          status: 'error' in body ? 403 : 200,
          headers: { 'content-type': 'application/json' },
          body: (async function* () {
            await Promise.resolve();
            yield new TextEncoder().encode(JSON.stringify(body));
          })(),
        };
      },
      isOffline: () => false,
      sleep: () => Promise.resolve(),
    });
    const sources = createSources({
      http,
      lastfm: () => null,
      listenbrainz: () => null,
      notify: (n) => notices.push(n),
      draft: () => undefined,
      now: () => clock,
      sleep: (ms) => {
        clock += ms;
        return Promise.resolve();
      },
    });
    const read = createChildJob(inProcess, HistoryFileSchema, 20_000);
    const undoLog = new UndoLog(db, () => clock);
    const history = createHistory({
      sqlite: db,
      parse: (path) => read({ history: path }),
      pick: () => Promise.resolve(chosen),
      confirm: () => Promise.resolve(answer),
      lastfm: () => (connected ? { ...LASTFM, user: account } : null),
      paced: (r) => sources.paced(r),
      http,
      undoLog,
      notify: (n) => notices.push(n),
      changed: (s) => states.push(s),
      now: () => clock,
      attachDelayMs: 0,
    });
    const none = (): undefined => undefined;
    registerUndo(undoLog, (n) => notices.push(n), {
      history_import: (e) => history.undo(e.payload.id),
      playlist_edit: none,
      playlist_delete: none,
      tag_edit: none,
      file_move: none,
      review: none,
      library_remove: none,
      trash: none,
      doctor_ignore: none,
      remux: none,
    });
    return history;
  };

  /** Last.fm's user.getRecentTracks over `scrobbles` (newest first), with the song playing now. */
  function lastfmAnswer(form: URLSearchParams): Record<string, unknown> {
    const fields = Object.fromEntries([...form].filter(([k]) => k !== 'api_sig'));
    if (form.get('sk') !== LASTFM.session || form.get('api_sig') !== sign(fields, LASTFM.secret))
      return { error: 9, message: 'Invalid session key' };
    const limit = Number(form.get('limit'));
    const page = Number(form.get('page'));
    const from = Number(form.get('from') ?? 0);
    const to = Number(form.get('to'));
    const range = scrobbles.filter((s) => s.uts >= from && s.uts < to);
    const slice = range.slice((page - 1) * limit, page * limit).map((s) => ({
      name: s.name,
      mbid: s.mbid ?? '',
      artist: { mbid: '', '#text': s.artist },
      album: { mbid: '', '#text': 'Some Album' },
      date: { uts: String(s.uts), '#text': '01 Mar 2024, 20:00' },
      url: 'https://www.last.fm/music/x/_/y',
    }));
    const now = { name: 'Playing Now', artist: { '#text': 'X' }, '@attr': { nowplaying: 'true' } };
    return {
      recenttracks: {
        track: page === 1 ? [now, ...slice] : slice,
        '@attr': {
          user: LASTFM.user,
          page: String(page),
          perPage: String(limit),
          totalPages: String(Math.max(1, Math.ceil(range.length / limit))),
          total: String(range.length),
        },
      },
    };
  }

  const count = (sql: string, ...args: unknown[]): number =>
    db
      .prepare(`SELECT count(*) FROM plays WHERE ${sql}`)
      .pluck()
      .get(...args) as number;
  const command = async (id: string, args: unknown = {}): Promise<void> => {
    const r = await dispatch(id, args, 'menu');
    if (!r.ok) throw new Error(`${id}: ${r.error.code}`);
  };
  const keys = (): string[] => notices.map((n) => n.messageKey);
  /** A folder holding an export's files. */
  const folder = (files: Record<string, string>): string => {
    const f = mkdtempSync(join(dir, 'export-'));
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(f, name, '..'), { recursive: true });
      writeFileSync(join(f, name), text);
    }
    return f;
  };
  const song = (i: number): Song => {
    const s = library[i];
    if (!s) throw new Error(`no song ${String(i)}`);
    return s;
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'nusic-history-'));
    const o = openDatabase({
      file: join(dir, 'library.sqlite'),
      migrationsDir: join(import.meta.dirname, '../db/migrations'),
      backupsDir: join(dir, 'backups'),
      appVersion: '0.0.1',
    });
    if (!o.ok) throw new Error(o.error.code);
    db = o.value.sqlite;
    db.prepare("INSERT INTO library_roots (path, mode) VALUES (?, 'watched')").run(dir);
    library = songs(8, 3);
    // The last two songs arrive later.
    new LibraryRepo(db).applyBatch(1, library.slice(0, 6).map(songRecord), 1);
    clock = T0 + 400 * DAY;
    chosen = null;
    answer = true;
    connected = true;
    account = LASTFM.user;
    hiccups = [];
    notices = [];
    states = [];
    scrobbles = [];
    sent = [];
    gate = null;
    h = make();
    await h.start();
  });
  afterEach(() => {
    h.stop();
  });

  it('imports an export folder: labelled plays matched to songs, two imports, nothing scrobbled', async () => {
    const [a, b, c] = [song(0), song(1), song(6)];
    const ext = [
      extendedRow({
        ts: new Date(T0).toISOString(),
        ms: 200_000,
        track: a.title,
        artist: a.artist,
      }),
      extendedRow({
        ts: new Date(T0 + 600_000).toISOString(),
        ms: 15_000,
        track: b.title,
        artist: b.artist,
        reasonEnd: 'fwdbtn',
      }),
      extendedRow({
        ts: new Date(T0 + 900_000).toISOString(),
        ms: 180_000,
        track: c.title,
        artist: c.artist,
      }),
      extendedRow({ ts: new Date(T0 + 999_000).toISOString(), ms: 600_000, track: null }),
    ];
    const f = folder({
      'Spotify Extended Streaming History/Streaming_History_Audio_2024.json': JSON.stringify(ext),
      // The same file again, as a Downloads folder often has it: its plays count once.
      'Spotify Extended Streaming History/Streaming_History_Audio_2024 (1).json':
        JSON.stringify(ext),
      'Spotify Extended Streaming History/ReadMeFirst.pdf': 'not read',
      'Spotify Account Data/Playlist1.json': '{"playlists": []}',
      'listenbrainz/user.json': '{"user_id": 1, "username": "x"}\n',
      'listenbrainz/listens/2024/3.jsonl': [
        listenLine({ at: T0 + DAY, track: a.title, artist: a.artist, durationMs: 210_000 }),
        listenLine({ at: T0 + 2 * DAY, track: 'Not In The Library', artist: 'Nobody' }),
      ].join('\n'),
    });
    chosen = [f];
    await command('history.chooseFiles');

    expect(count("source = 'import:spotify'")).toBe(3);
    expect(count("source = 'import:listenbrainz'")).toBe(2);
    expect(count('history_id IS NULL')).toBe(0);
    // Matched by artist and title; the song the library lacks keeps its snapshot.
    const row = (title: string) =>
      db
        .prepare(
          `SELECT track_id AS trackId, started_at AS at, ms_listened AS ms, completed, skipped,
            track_snapshot_json AS snap FROM plays WHERE track_snapshot_json ->> '$.title' = ?
          ORDER BY started_at`,
        )
        .all(title) as {
        trackId: number | null;
        at: number;
        ms: number;
        completed: number;
        skipped: number;
        snap: string;
      }[];
    expect(row(a.title).map((r) => r.trackId !== null)).toEqual([true, true]);
    expect(row(a.title)[0]).toMatchObject({ at: T0 - 200_000, ms: 200_000, completed: 1 });
    expect(row(b.title)[0]).toMatchObject({ completed: 0, skipped: 1 });
    expect(row(c.title)[0]?.trackId).toBeNull();
    expect(JSON.parse(row(c.title)[0]?.snap ?? '')).toEqual({
      title: c.title,
      artists: c.artist,
      album: 'Early Tapes',
    });

    // Imported plays change no song's counts, and nothing waits to be scrobbled (ADR-302).
    expect(db.prepare('SELECT sum(play_count) FROM tracks').pluck().get()).toBe(0);
    expect(
      db.prepare('SELECT sum(skip_count) + count(last_played_at) FROM tracks').pluck().get(),
    ).toBe(0);
    expect(db.prepare('SELECT count(*) FROM scrobble_queue').pluck().get()).toBe(0);

    const { imports } = h.state();
    expect(imports.map((i) => [i.source, i.plays, i.matched])).toEqual([
      ['listenbrainz', 2, 1],
      ['spotify', 3, 2],
    ]);
    expect(imports[1]?.skipped).toBe(4 + 1); // the duplicate file's rows and the podcast
    expect(imports[1]).toMatchObject({ from: T0 - 200_000, to: T0 + 900_000 - 180_000 });
    expect(notices.filter((n) => n.messageKey === 'notice.history.imported')).toHaveLength(2);
    expect(notices.at(-1)).toMatchObject({
      params: { count: 2, matched: 1, already: 0, source: 'ListenBrainz' },
      undo: expect.any(Number) as number,
    });
    expect(states.some((s) => s.busy?.step === 'files')).toBe(true);
    expect(h.state().busy).toBeNull();

    // The stats count them and say they're imported.
    const stats = createStats(db).get('all', clock);
    expect(stats).toMatchObject({ plays: 4, imported: 4 });
  });

  it('leaves out plays already in the history: local listens, earlier imports, a re-import', async () => {
    const a = song(0);
    // A listen in Nusic that Last.fm also got as a scrobble, at the same second.
    db.prepare(
      `INSERT INTO plays (track_id, track_snapshot_json, started_at, ms_listened, completed,
        skipped, source) VALUES (1, json_object('title', ?, 'artists', ?), ?, 200000, 1, 0, 'local')`,
    ).run(a.title, a.artist, T0 + 123);
    const basic = [
      { endTime: '2024-03-01 20:01', artistName: a.artist, trackName: a.title, msPlayed: 100_000 },
      { endTime: '2024-03-01 21:10', artistName: a.artist, trackName: a.title, msPlayed: 100_000 },
    ];
    // Basic history: its first play is the local one, a minute's rounding away.
    chosen = [folder({ 'StreamingHistory_music_0.json': JSON.stringify(basic) })];
    await command('history.chooseFiles');
    expect(count("source = 'import:spotify'")).toBe(1);
    expect(notices.at(-1)?.params).toMatchObject({ count: 1, already: 1 });
    // The extended history repeats both, to the second.
    chosen = [
      folder({
        'Streaming_History_Audio_2024.json': JSON.stringify([
          extendedRow({
            ts: '2024-03-01T20:01:40Z',
            ms: 100_000,
            track: a.title,
            artist: a.artist,
          }),
          extendedRow({
            ts: '2024-03-01T21:10:12Z',
            ms: 100_000,
            track: a.title,
            artist: a.artist,
          }),
          extendedRow({
            ts: '2024-03-01T21:13:12Z',
            ms: 100_000,
            track: a.title,
            artist: a.artist,
          }),
        ]),
      }),
    ];
    await command('history.chooseFiles');
    expect(count("source = 'import:spotify'")).toBe(2);
    // The same again adds nothing, and leaves no empty import behind.
    await command('history.chooseFiles');
    expect(keys().at(-1)).toBe('notice.history.nothingNew');
    expect(h.state().imports).toHaveLength(2);
    expect(count("source = 'local'")).toBe(1);
    expect(SAME_PLAY_MS).toBe(60_000);
  });

  it('undoes an import whole, and removes one after asking', async () => {
    const a = song(0);
    const line = (i: number) => listenLine({ at: T0 + i * DAY, track: a.title, artist: a.artist });
    chosen = [folder({ '1.jsonl': [line(0), line(1)].join('\n') })];
    await command('history.chooseFiles');
    chosen = [folder({ '2.jsonl': [line(2), line(3), line(4)].join('\n') })];
    await command('history.chooseFiles');
    expect(count('history_id IS NOT NULL')).toBe(5);

    // Undo takes the newest import away.
    await command('edit.undo', {});
    expect(count('history_id IS NOT NULL')).toBe(2);
    expect(keys().at(-1)).toBe('notice.history.undone');
    const [first] = h.state().imports;
    if (!first) throw new Error('no import');

    // Removing asks first; Cancel keeps everything.
    answer = false;
    await command('history.remove', { id: first.id });
    expect(count('history_id IS NOT NULL')).toBe(2);
    answer = true;
    await command('history.remove', { id: first.id });
    expect(count('history_id IS NOT NULL')).toBe(0);
    expect(db.prepare('SELECT count(*) FROM history_imports').pluck().get()).toBe(0);
    expect(notices.at(-1)).toMatchObject({
      messageKey: 'notice.history.removed',
      params: { count: 2 },
    });
    // Its undo entry has nothing left to undo.
    await command('edit.undo', {});
    expect(keys().at(-1)).toBe('notice.undo.nothing');
  });

  it('attaches unmatched plays to their songs when they arrive, and a scrobble takes their length', async () => {
    const [late, other] = [song(6), song(7)];
    scrobbles = [
      { uts: T0 / 1000 + 600, name: late.title, artist: late.artist },
      { uts: T0 / 1000 + 300, name: other.title, artist: other.artist, mbid: MBID },
    ];
    await command('history.lastfm');
    expect(count('track_id IS NULL')).toBe(2);
    const repo = new LibraryRepo(db);
    repo.applyBatch(1, [songRecord(late, 6)], clock);
    h.kick();
    await waitFor(() => {
      expect(count('track_id IS NOT NULL')).toBe(1);
    });
    expect(h.state().imports[0]).toMatchObject({ plays: 2, matched: 1 });
    const id = db
      .prepare('SELECT id FROM tracks WHERE title = ?')
      .pluck()
      .get(late.title) as number;
    expect(
      db
        .prepare('SELECT track_id AS t, ms_listened AS ms FROM plays WHERE track_id IS NOT NULL')
        .get(),
    ).toEqual({ t: id, ms: late.durationMs });
    // The other song arrives under another title, carrying the scrobble's MusicBrainz ID.
    repo.applyBatch(1, [songRecord({ ...other, title: 'Renamed' }, 7)], clock);
    db.prepare('UPDATE tracks SET mb_recording_id = ? WHERE title = ?').run(MBID, 'Renamed');
    h.kick();
    await waitFor(() => {
      expect(count('track_id IS NULL')).toBe(0);
    });
    expect(h.state().imports[0]).toMatchObject({ plays: 2, matched: 2 });
  });

  it('takes away what a failed save wrote, and says so', async () => {
    db.exec(`CREATE TRIGGER boom BEFORE INSERT ON plays WHEN NEW.ms_listened = 4321
      BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    // The oldest play fails, in the second transaction, after 5,000 were written.
    const lines = Array.from({ length: 6_000 }, (_, i) =>
      listenLine({
        at: T0 - i * 600_000,
        track: `S${String(i)}`,
        artist: 'A',
        durationMs: i === 5_999 ? 4321 : 200_000,
      }),
    );
    chosen = [folder({ 'listens.jsonl': lines.join('\n') })];
    await dispatch('history.chooseFiles', {}, 'menu');
    expect(keys()).toContain('error.history.failed');
    expect(count('1')).toBe(0);
    expect(db.prepare('SELECT count(*) FROM history_imports').pluck().get()).toBe(0);
    expect(h.state()).toEqual({ imports: [], busy: null });
  });

  it('finishes at the next launch what a quit cut short', async () => {
    db.prepare(
      "INSERT INTO history_imports (id, source, name, created_at) VALUES (9, 'spotify', 'x', 1)",
    ).run();
    db.prepare(
      `INSERT INTO plays (track_snapshot_json, started_at, ms_listened, completed, skipped,
      source, history_id) VALUES ('{"title":"t"}', 1, 1, 1, 0, 'import:spotify', 9)`,
    ).run();
    h.stop();
    h = make();
    await h.start();
    expect(count('1')).toBe(0);
    expect(db.prepare('SELECT count(*) FROM history_imports').pluck().get()).toBe(0);
  });

  it("reads Last.fm's scrobbles a page a second, asks again after a hiccup, then only newer ones", async () => {
    scrobbles = Array.from({ length: 450 }, (_, i) => ({
      uts: T0 / 1000 - i * 300,
      name: song(i % 6).title,
      artist: song(i % 6).artist,
    }));
    hiccups = ['down', 'empty'];
    await command('history.lastfm');
    expect(count("source = 'import:lastfm'")).toBe(450);
    expect(count("source = 'import:lastfm' AND track_id IS NOT NULL")).toBe(450);
    // Signed POSTs to user.getRecentTracks, 200 a page, the newest end pinned, a second apart.
    expect(
      sent.map((s) => [s.form.get('method'), s.form.get('page'), s.form.get('limit')]),
    ).toEqual([
      ['user.getRecentTracks', '1', '200'],
      ['user.getRecentTracks', '2', '200'],
      ['user.getRecentTracks', '2', '200'],
      ['user.getRecentTracks', '2', '200'],
      ['user.getRecentTracks', '3', '200'],
    ]);
    expect(
      sent.every((s) => s.form.get('to') === String(Math.floor(T0 / 1000) + 400 * 86_400)),
    ).toBe(true);
    expect(sent[0]?.form.has('from')).toBe(false);
    for (let i = 1; i < sent.length; i++)
      expect((sent[i]?.at ?? 0) - (sent[i - 1]?.at ?? 0)).toBeGreaterThanOrEqual(SPACING_MS);
    expect(states.some((s) => s.busy?.step === 'lastfm' && s.busy.total === 3)).toBe(true);
    // A scrobble is a counted listen as long as its song.
    expect(
      db.prepare("SELECT min(ms_listened) FROM plays WHERE source = 'import:lastfm'").pluck().get(),
    ).toBeGreaterThan(0);

    // Next time, from the newest imported: the one at that second comes back and is left out.
    scrobbles.unshift({ uts: T0 / 1000 + 900, name: song(0).title, artist: song(0).artist });
    sent = [];
    await command('history.lastfm');
    expect(sent.map((s) => s.form.get('from'))).toEqual([String(T0 / 1000)]);
    expect(count("source = 'import:lastfm'")).toBe(451);
    expect(h.state().imports).toHaveLength(2);

    // Another account starts from its own beginning; what it repeats is left out.
    account = 'early_bird';
    sent = [];
    await command('history.lastfm');
    expect(sent[0]?.form.has('from')).toBe(false);
    expect(keys().at(-1)).toBe('notice.history.nothingNew');

    // A page that fails three times fails the read, and nothing is saved.
    account = 'third';
    hiccups = ['down', 'down', 'down'];
    expect((await dispatch('history.lastfm', {}, 'menu')).ok).toBe(false);
    expect(keys().at(-1)).toBe('error.sources.lastfmUnreachable');
    expect(h.state().imports).toHaveLength(2);
  });

  it('stops a Last.fm read when asked, saving nothing, and needs a connection', async () => {
    scrobbles = Array.from({ length: 450 }, (_, i) => ({
      uts: T0 / 1000 - i,
      name: `S${String(i)}`,
      artist: 'A',
    }));
    let open = (): void => undefined;
    gate = new Promise((r) => {
      open = r;
    });
    const reading = dispatch('history.lastfm', {}, 'menu');
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    // A second import waits for the first, without opening the picker.
    chosen = [dir];
    expect(await dispatch('history.chooseFiles', {}, 'menu')).toMatchObject({ ok: false });
    expect(keys()).toContain('notice.history.busy');
    await command('history.cancel');
    open();
    gate = null;
    expect((await reading).ok).toBe(false);
    expect(keys().at(-1)).toBe('notice.history.canceled');
    expect(count('1')).toBe(0);
    expect(h.state().busy).toBeNull();

    connected = false;
    expect((await dispatch('history.lastfm', {}, 'menu')).ok).toBe(false);
    expect(keys().at(-1)).toBe('error.sources.lastfmNotConnected');
  });

  it('says so when the folder holds no history', async () => {
    const f = folder({
      'Playlist1.json': '{"playlists": []}',
      'notes.txt': 'hi',
      'StreamingHistory_music_0.json': '',
    });
    truncateSync(join(f, 'StreamingHistory_music_0.json'), 33 * 1024 * 1024);
    chosen = [f];
    expect((await dispatch('history.chooseFiles', {}, 'menu')).ok).toBe(false);
    expect(notices.find((n) => n.messageKey === 'notice.history.tooLarge')?.params).toEqual({
      count: 1,
    });
    expect(keys().at(-1)).toBe('notice.history.noHistory');
    chosen = null;
    await command('history.chooseFiles');
    expect(h.state().imports).toEqual([]);
  });
});
