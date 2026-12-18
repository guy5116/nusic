// Lyrics (phase-4 §4.7): which source shows, when LRCLIB is asked and what it is sent, and where
// found and made lyrics go. The network is the net client with a stubbed transport.
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import type { Lyrics } from '../../shared/lyrics';
import type { ScanRecord, Tags } from '../../shared/scanner-protocol';
import { settingById, type SettingValue } from '../../shared/settings';
import { openDatabase } from '../db/database';
import { LibraryRepo } from '../library/repo';
import { Roots, type RootMode } from '../library/roots';
import { createNetClient, USER_AGENT, type TransportRequest } from '../net/client';
import { createLrclib } from './lrclib';
import { ASK_AGAIN_MS, createLyrics, RETRY_FAILED_MS } from './service';
import { LyricsStore } from './store';

const tags = (over: Partial<Tags> = {}): Tags => ({
  durationMs: 214_400,
  container: null,
  codec: null,
  bitrate: null,
  sampleRate: null,
  channels: null,
  title: 'Song',
  titleSort: null,
  artist: 'Ann feat. Bob',
  artists: [],
  artistSort: null,
  albumArtist: null,
  album: 'First',
  trackNo: null,
  trackTotal: null,
  discNo: null,
  discTotal: null,
  year: null,
  genres: [],
  compilation: false,
  isrc: null,
  mbRecordingId: null,
  mbReleaseId: null,
  mbReleaseGroupId: null,
  rgTrackGain: null,
  rgTrackPeak: null,
  rgAlbumGain: null,
  rgAlbumPeak: null,
  remixers: [],
  lyrics: null,
  ...over,
});

const synced = (text: string): Lyrics => ({ synced: true, lines: [{ ms: 1000, text }] });
const plain = (text: string): Lyrics => ({ synced: false, lines: [{ ms: null, text }] });

/** An answer from the stubbed LRCLIB: a status and a JSON body. */
type Answer = { status: number; body?: unknown; headers?: Record<string, string> };

async function setup(opts: { mode?: RootMode; record?: Partial<ScanRecord> } = {}) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nusic-lyrics-')));
  const music = join(dir, 'Music');
  mkdirSync(join(music, 'A'), { recursive: true });
  writeFileSync(join(music, 'A/Song.flac'), 'x');
  const opened = openDatabase({
    file: join(dir, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const sqlite: Database.Database = opened.value.sqlite;
  const roots = new Roots(sqlite);
  const root = await roots.add(music, opts.mode ?? 'watched', 1);
  if (!root.ok) throw new Error(root.error.code);
  new LibraryRepo(sqlite).applyBatch(
    root.value.id,
    [{ rel: 'A/Song.flac', size: 1, mtimeMs: 1, tags: tags(), error: null, ...opts.record }],
    1,
  );
  const trackId = sqlite.prepare('SELECT id FROM tracks').pluck().get() as number;

  const answers: Answer[] = [];
  const requests: TransportRequest[] = [];
  const settings = {
    'lyrics.online': true,
    'lyrics.writeLrc': 'managed' as SettingValue<'lyrics.writeLrc'>,
    'network.offline': false,
  };
  let clock = 1_000_000;
  const http = createNetClient({
    transport: (req) => {
      requests.push(req);
      const a = answers.shift() ?? { status: 404, body: { statusCode: 404 } };
      const bytes = new TextEncoder().encode(JSON.stringify(a.body ?? {}));
      return Promise.resolve({
        status: a.status,
        headers: { 'content-type': 'application/json', ...a.headers },
        body: (async function* () {
          await Promise.resolve();
          yield bytes;
        })(),
      });
    },
    isOffline: () => settings['network.offline'],
    sleep: () => Promise.resolve(),
  });
  const changed = vi.fn<(id: number) => void>();
  const notify = vi.fn();
  // The OS trash: a folder the trashed file moves to.
  const bin = join(dir, 'Trash');
  mkdirSync(bin);
  const trash = vi.fn((path: string) => {
    renameSync(path, join(bin, basename(path)));
    return Promise.resolve();
  });
  const lyrics = createLyrics({
    sqlite,
    store: new LyricsStore(sqlite),
    lrclib: createLrclib({ http, sleep: () => Promise.resolve() }),
    root: (id) => roots.get(id),
    setting: (id) => settings[id] as never,
    trash,
    changed,
    notify,
    now: () => clock,
  });
  /** Gets the view, and again once a lookup it started has finished. */
  const settled = async () => {
    const first = lyrics.get(trackId);
    if (!first.looking) return first;
    // 20 s, as tests/fixtures/downloads.ts waits: a loaded Windows runner is slow.
    await vi.waitFor(
      () => {
        expect(changed).toHaveBeenCalled();
      },
      { timeout: 20_000, interval: 20 },
    );
    changed.mockClear();
    return lyrics.get(trackId);
  };
  return {
    sqlite,
    music,
    bin,
    trackId,
    lyrics,
    answers,
    requests,
    settings,
    trash,
    notify,
    settled,
    tick: (ms: number) => (clock += ms),
  };
}

const record = (over: Record<string, unknown> = {}) => ({
  id: 7,
  trackName: 'Song',
  artistName: 'Ann',
  albumName: 'First',
  duration: 214,
  instrumental: false,
  plainLyrics: 'Plain one',
  syncedLyrics: '[00:01.00]Synced one\n[00:02.00]Synced two',
  ...over,
});

describe('lyrics', () => {
  it('asks LRCLIB nothing until the user turns it on, or when offline', async () => {
    const env = await setup();
    env.settings['lyrics.online'] = false;
    expect(env.lyrics.get(env.trackId)).toMatchObject({ lyrics: null, online: 'off' });
    env.settings['lyrics.online'] = true;
    env.settings['network.offline'] = true;
    expect(env.lyrics.get(env.trackId)).toMatchObject({ online: 'offline', looking: false });
    expect(env.requests).toEqual([]);
  });

  it('asks by the song’s signature with an honest User-Agent, and keeps the synced answer', async () => {
    const env = await setup();
    env.answers.push({ status: 200, body: record() });
    const view = await env.settled();
    expect(view).toMatchObject({ source: 'lrclib', online: 'on', looking: false, failed: false });
    expect(view.lyrics?.lines.map((l) => l.text)).toEqual(['Synced one', 'Synced two']);
    expect(env.requests).toHaveLength(1);
    const req = env.requests[0];
    const url = new URL(req?.url ?? '');
    expect(url.origin + url.pathname).toBe('https://lrclib.net/api/get');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      track_name: 'Song',
      artist_name: 'Ann', // the primary artist
      album_name: 'First',
      duration: '214',
    });
    expect(req?.headers['user-agent']).toBe(USER_AGENT);
    // Synced lyrics are kept: not asked again.
    expect(env.lyrics.get(env.trackId).looking).toBe(false);
    expect(env.requests).toHaveLength(1);
    // A watched folder gets no .lrc by default.
    expect(readdirSync(join(env.music, 'A'))).toEqual(['Song.flac']);
  });

  it('remembers that LRCLIB had nothing, and asks again a month later', async () => {
    const env = await setup();
    expect((await env.settled()).lyrics).toBeNull(); // the stub's default is a 404
    expect(env.lyrics.get(env.trackId).looking).toBe(false);
    env.tick(ASK_AGAIN_MS + 1);
    env.answers.push({ status: 200, body: record({ syncedLyrics: null }) });
    const view = await env.settled();
    expect(view).toMatchObject({ source: 'lrclib', lyrics: plain('Plain one') });
    expect(env.requests).toHaveLength(2);
  });

  it('takes an instrumental as no lyrics, and an outage as nothing learned', async () => {
    const env = await setup();
    env.answers.push({ status: 503 }, { status: 503 });
    expect(await env.settled()).toMatchObject({ lyrics: null, failed: true });
    // Not asked again at once (the panel fetches again after every lookup).
    expect(env.lyrics.get(env.trackId)).toMatchObject({ looking: false, failed: true });
    env.tick(RETRY_FAILED_MS + 1);
    env.answers.push({ status: 200, body: record({ instrumental: true }) });
    expect(await env.settled()).toMatchObject({ lyrics: null, failed: false });
    expect(env.lyrics.get(env.trackId).looking).toBe(false);
    expect(env.requests).toHaveLength(3); // the outage was retried once
  });

  it('pauses lookups for as long as a rate limit asks', async () => {
    const env = await setup();
    env.answers.push({ status: 429, headers: { 'retry-after': '3600' } });
    expect(await env.settled()).toMatchObject({ failed: true });
    env.tick(RETRY_FAILED_MS + 1);
    expect(env.lyrics.get(env.trackId).looking).toBe(false);
    env.tick(3600 * 1000);
    env.answers.push({ status: 200, body: record() });
    expect(await env.settled()).toMatchObject({ source: 'lrclib', failed: false });
    expect(env.requests).toHaveLength(2);
  });

  it('shows the file’s own synced lyrics without asking, and asks for unsynced ones', async () => {
    const own = await setup({ record: { tags: tags({ lyrics: synced('From the tags') }) } });
    expect(own.lyrics.get(own.trackId)).toMatchObject({ source: 'tag', looking: false });
    expect(own.requests).toEqual([]);

    const words = await setup({ record: { tags: tags({ lyrics: plain('Tag words') }) } });
    words.answers.push({ status: 200, body: record() });
    expect(words.lyrics.get(words.trackId)).toMatchObject({ source: 'tag', looking: true });
    expect(await words.settled()).toMatchObject({ source: 'lrclib' }); // synced wins
  });

  it('writes an .lrc for found lyrics in a managed folder, never over one that is there', async () => {
    const env = await setup({ mode: 'managed' });
    env.answers.push({ status: 200, body: record() });
    await env.settled();
    const file = join(env.music, 'A/Song.lrc');
    expect(readFileSync(file, 'utf8')).toBe('[00:01.00]Synced one\n[00:02.00]Synced two\n');
    // The scanner sees it as read already.
    const st = statSync(file);
    expect(env.sqlite.prepare('SELECT lrc_sig FROM tracks').pluck().get()).toBe(
      `${String(st.size)}:${String(Math.floor(st.mtimeMs))}`,
    );
    expect(readdirSync(join(env.music, 'A')).sort()).toEqual(['Song.flac', 'Song.lrc']);

    const other = await setup({ mode: 'managed' });
    writeFileSync(join(other.music, 'A/Song.LRC'), 'mine');
    other.answers.push({ status: 200, body: record() });
    await other.settled();
    expect(readFileSync(join(other.music, 'A/Song.LRC'), 'utf8')).toBe('mine');
    expect(readdirSync(join(other.music, 'A')).sort()).toEqual(['Song.LRC', 'Song.flac']);
  });

  it('saves the editor’s lyrics: shown first, in an .lrc only where allowed, the old one trashed', async () => {
    const watched = await setup({ record: { tags: tags({ lyrics: synced('Tags') }) } });
    expect((await watched.lyrics.save(watched.trackId, synced('Mine'))).ok).toBe(true);
    expect(watched.lyrics.get(watched.trackId)).toMatchObject({
      source: 'user',
      lyrics: synced('Mine'),
    });
    expect(readdirSync(join(watched.music, 'A'))).toEqual(['Song.flac']);
    expect(watched.notify).toHaveBeenCalledWith({
      level: 'info',
      messageKey: 'notice.lyrics.saved',
    });

    const managed = await setup({ mode: 'managed' });
    writeFileSync(join(managed.music, 'A/Song.lrc'), 'old');
    await managed.lyrics.save(managed.trackId, synced('New'));
    expect(managed.trash).toHaveBeenCalledWith(join(managed.music, 'A/Song.lrc'));
    expect(readFileSync(join(managed.bin, 'Song.lrc'), 'utf8')).toBe('old');
    expect(readFileSync(join(managed.music, 'A/Song.lrc'), 'utf8')).toBe('[00:01.00]New\n');
    expect(managed.notify).toHaveBeenCalledWith({
      level: 'info',
      messageKey: 'notice.lyrics.savedFile',
    });
    // No temp file is left behind.
    expect(readdirSync(join(managed.music, 'A')).sort()).toEqual(['Song.flac', 'Song.lrc']);
    // The words are searchable.
    expect(
      managed.sqlite
        .prepare("SELECT rowid FROM lyrics_fts WHERE lyrics_fts MATCH 'new'")
        .pluck()
        .all(),
    ).toEqual([managed.trackId]);
  });

  it('trashes the old .lrc only once the new one is on disk (ADR-463)', async () => {
    const env = await setup({ mode: 'managed' });
    const folder = join(env.music, 'A');
    writeFileSync(join(folder, 'Song.lrc'), 'old');
    const ready: string[] = [];
    env.trash.mockImplementationOnce((path) => {
      // The new lyrics already sit in a temp file beside the old one.
      for (const n of readdirSync(folder))
        if (n.startsWith('.nusic-tmp-')) ready.push(readFileSync(join(folder, n), 'utf8'));
      renameSync(path, join(env.bin, basename(path)));
      return Promise.resolve();
    });
    expect((await env.lyrics.save(env.trackId, synced('New'))).ok).toBe(true);
    expect(ready).toEqual(['[00:01.00]New\n']);
  });

  it('keeps the old .lrc and says so when the new one can’t be put in place', async () => {
    // The trash refuses: the old file stays where it is, and no temp file is left.
    const refused = await setup({ mode: 'managed' });
    const folder = join(refused.music, 'A');
    writeFileSync(join(folder, 'Song.lrc'), 'old');
    refused.trash.mockRejectedValueOnce(new Error('no trash here'));
    expect(await refused.lyrics.save(refused.trackId, synced('New'))).toMatchObject({
      ok: false,
      error: { code: 'LYRICS_FILE', messageKey: 'error.lyrics.file' },
    });
    expect(readdirSync(folder).sort()).toEqual(['Song.flac', 'Song.lrc']);
    expect(readFileSync(join(folder, 'Song.lrc'), 'utf8')).toBe('old');
    expect(refused.notify).toHaveBeenCalledWith({
      level: 'error',
      messageKey: 'error.lyrics.file',
    });
    expect(refused.notify).not.toHaveBeenCalledWith(
      expect.objectContaining({ messageKey: expect.stringMatching(/^notice\.lyrics\.saved/) }),
    );
    // The lyrics themselves are kept in the library.
    expect(refused.lyrics.get(refused.trackId)).toMatchObject({ source: 'user' });

    // The rename fails after the old one went (a folder took its name): it is in the trash.
    const late = await setup({ mode: 'managed' });
    const lateFolder = join(late.music, 'A');
    writeFileSync(join(lateFolder, 'Song.lrc'), 'old');
    late.trash.mockImplementationOnce((path) => {
      renameSync(path, join(late.bin, basename(path)));
      mkdirSync(join(path, 'taken'), { recursive: true });
      return Promise.resolve();
    });
    expect(await late.lyrics.save(late.trackId, synced('New'))).toMatchObject({
      ok: false,
      error: { messageKey: 'error.lyrics.fileTrashed' },
    });
    expect(readFileSync(join(late.bin, 'Song.lrc'), 'utf8')).toBe('old');
    expect(readdirSync(lateFolder).filter((n) => n.startsWith('.nusic-tmp-'))).toEqual([]);
  });

  it('writes no .lrc until the user turns it on, not even in the managed folder (ADR-462)', async () => {
    const env = await setup({ mode: 'managed' });
    env.settings['lyrics.writeLrc'] = settingById.get('lyrics.writeLrc')
      ?.default as SettingValue<'lyrics.writeLrc'>;
    env.answers.push({ status: 200, body: record() });
    expect((await env.settled()).source).toBe('lrclib');
    await env.lyrics.save(env.trackId, synced('Mine'));
    expect(readdirSync(join(env.music, 'A'))).toEqual(['Song.flac']);
  });

  it('writes .lrc files where lyrics.writeLrc says: every folder, or none', async () => {
    const all = await setup();
    all.settings['lyrics.writeLrc'] = 'all';
    all.answers.push({ status: 200, body: record() });
    await all.settled();
    expect(readdirSync(join(all.music, 'A')).sort()).toEqual(['Song.flac', 'Song.lrc']);

    const never = await setup({ mode: 'managed' });
    never.settings['lyrics.writeLrc'] = 'never';
    await never.lyrics.save(never.trackId, synced('Mine'));
    expect(readdirSync(join(never.music, 'A'))).toEqual(['Song.flac']);
    expect(never.trash).not.toHaveBeenCalled();
  });

  it('leaves an .lrc whose name differs only in case alone, even on save', async () => {
    const env = await setup({ mode: 'managed' });
    writeFileSync(join(env.music, 'A/song.lrc'), 'theirs');
    await env.lyrics.save(env.trackId, synced('Mine'));
    expect(env.trash).not.toHaveBeenCalled();
    expect(readFileSync(join(env.music, 'A/song.lrc'), 'utf8')).toBe('theirs');
    expect(env.lyrics.get(env.trackId)).toMatchObject({ source: 'user', lyrics: synced('Mine') });
  });

  it('cleans what the renderer sends, and refuses lyrics without words', async () => {
    const env = await setup();
    const dirty: Lyrics = { synced: true, lines: [{ ms: 1000, text: 'a\u0002b\n[ar:x]' }] };
    await env.lyrics.save(env.trackId, dirty);
    expect(env.lyrics.get(env.trackId).lyrics).toEqual(synced('ab[ar:x]'));
    expect(await env.lyrics.save(env.trackId, plain(' '))).toMatchObject({
      ok: false,
      error: { code: 'LYRICS_EMPTY' },
    });
  });

  it('refuses a song it doesn’t know', async () => {
    const env = await setup();
    expect(await env.lyrics.save(999, synced('x'))).toMatchObject({
      ok: false,
      error: { code: 'LYRICS_NO_TRACK' },
    });
  });
});
