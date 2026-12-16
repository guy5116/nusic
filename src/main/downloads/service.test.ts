// The one-URL service with the fake yt-dlp (ADR-100) and the real ffmpeg, through the real
// command dispatcher: what runs, what is refused, and what is left behind.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fakeTree, testFfmpegDir } from '../../../tests/fixtures/fake-tools/install';
import type { DownloadJob } from '../../shared/downloads';
import { err, ok } from '../../shared/result';
import type { ToolsStatus } from '../../shared/tools';
import { dispatch } from '../commands/dispatcher';
import { openDatabase } from '../db/database';
import type { NetLogRow } from '../net/client';
import type { ToolBinary } from '../tools/discover';
import { createDownloads } from './service';

const ffmpegDir = testFfmpegDir();
const exe = (name: string): string => (process.platform === 'win32' ? `${name}.exe` : name);
const IA = 'https://archive.org/details/musopen-chopin/Prelude+Op.+28+no.+14.mp3';

function setup(o: { managed?: boolean; accept?: boolean; deno?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-downloads-'));
  const userData = join(dir, 'userData');
  // Left by an earlier session: cleared at launch (ADR-102).
  mkdirSync(join(userData, 'staging', 'old'), { recursive: true });
  writeFileSync(join(userData, 'staging', 'old', 'x.part'), 'x');
  const root = join(dir, 'Music');
  mkdirSync(root);
  const opened = openDatabase({
    file: join(userData, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(userData, 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const sqlite = opened.value.sqlite;
  sqlite.prepare("INSERT INTO library_roots (path, mode) VALUES (?, 'managed')").run(root);

  const ytdlp = fakeTree(join(dir, 'tool'));
  const paths: Partial<Record<ToolBinary, string>> = {
    'yt-dlp': ytdlp,
    ...(ffmpegDir
      ? { ffmpeg: join(ffmpegDir, exe('ffmpeg')), ffprobe: join(ffmpegDir, exe('ffprobe')) }
      : {}),
    ...(o.deno ? { deno: '/opt/deno' } : {}),
  };
  const settings = new Map<string, unknown>([
    ['network.allowLocalSources', false],
    ['network.offline', false],
    ['downloads.noticeAccepted', false],
  ]);
  const jobs: DownloadJob[] = [];
  const asked: string[] = [];
  const rows: NetLogRow[] = [];
  const views: string[] = [];
  const outside = new Set<string>();
  const service = createDownloads({
    userData,
    toolsReady: Promise.resolve(),
    sqlite,
    tools: {
      resolve: (b) => {
        const p = paths[b];
        return Promise.resolve(p ? ok(p) : err('TOOL_NOT_INSTALLED', 'error.tool.notInstalled'));
      },
      status: () =>
        Promise.resolve({
          tools: [{ binaries: [{ binary: 'yt-dlp', found: { version: '2026.12.12' } }] }],
        } as unknown as ToolsStatus),
    },
    library: {
      managedRoot: () => (o.managed === false ? undefined : { id: 1, path: root, mode: 'managed' }),
      index: (rootId: number, rel: string) =>
        Promise.resolve(
          Number(
            sqlite
              .prepare(
                `INSERT INTO tracks (root_id, rel_path, size, mtime_ms, title, sort_key)
                 VALUES (?, ?, 1, 1, 't', 't')`,
              )
              .run(rootId, rel).lastInsertRowid,
          ),
        ),
    } as never,
    settings: {
      get: ((id: string) => settings.get(id)) as never,
      set: (id, value) => {
        settings.set(id, value);
        return Promise.resolve(ok(value));
      },
    },
    record: (r) => rows.push(r),
    ask: ({ message }) => {
      asked.push(message);
      return Promise.resolve(o.accept !== false);
    },
    notify: () => undefined,
    publish: (j) => jobs.push(j),
    nav: (v) => views.push(v),
    outside,
    lookup: () => Promise.resolve(['207.241.224.2']),
  });
  const start = (url: string) => dispatch('downloads.start', { url }, 'menu');
  const finished = async (): Promise<DownloadJob> => {
    await vi.waitFor(
      () => {
        expect(['done', 'failed', 'canceled']).toContain(jobs.at(-1)?.stage);
      },
      { timeout: 20_000 },
    );
    // The staging folder goes in `finally`, just after the last stage is published.
    await vi.waitFor(() => {
      expect(readdirSync(join(userData, 'staging'))).toEqual([]);
    });
    const last = jobs.at(-1);
    if (!last) throw new Error('no job');
    return last;
  };
  return {
    userData,
    root,
    sqlite,
    service,
    settings,
    jobs,
    asked,
    rows,
    views,
    outside,
    start,
    finished,
  };
}

describe.skipIf(!ffmpegDir)('downloads service', () => {
  it('files a tagged track, logs each yt-dlp run in Network Activity and records its source', async () => {
    const s = setup();
    expect(await s.start(IA)).toEqual({ ok: true, value: {} });
    const job = await s.finished();
    expect(job).toMatchObject({ stage: 'done', title: 'Prelude Op. 28 no. 14', error: null });
    expect(s.jobs.map((j) => j.stage)).toEqual(
      expect.arrayContaining(['resolving', 'downloading', 'tagging', 'filing', 'indexing', 'done']),
    );
    expect(
      existsSync(join(s.root, 'aaron@musopen.org', 'Singles', 'Prelude Op. 28 no. 14.mp3')),
    ).toBe(true);
    expect(s.rows.map((r) => [r.host, r.purpose])).toEqual([
      ['archive.org', 'yt-dlp'],
      ['archive.org', 'yt-dlp'],
    ]);
    expect(
      s.sqlite.prepare('SELECT track_id, kind, source_id, tool_version FROM track_sources').all(),
    ).toEqual([
      {
        track_id: job.trackId,
        kind: 'internet-archive',
        source_id: 'musopen-chopin/Prelude Op. 28 no. 14.mp3',
        tool_version: '2026.12.12',
      },
    ]);
    expect(s.asked).toEqual(['Before you download']);
    expect(s.settings.get('downloads.noticeAccepted')).toBe(true);
  });

  it('declining the legal notice starts nothing, and asks again next time', async () => {
    const s = setup({ accept: false });
    expect((await s.start(IA)).ok).toBe(true);
    expect((await s.start(IA)).ok).toBe(true);
    expect(s.asked).toEqual(['Before you download', 'Before you download']);
    expect([s.jobs, s.rows]).toEqual([[], []]);
    expect(s.settings.get('downloads.noticeAccepted')).toBe(false);
  });

  it('a link from outside asks natively before anything runs', async () => {
    const s = setup({ accept: false });
    s.outside.add(IA);
    await s.start(IA);
    expect(s.asked).toEqual(['Download this link?']);
    expect(s.jobs).toEqual([]);
  });

  it.each([
    ['playlist', 'PLAYLIST'],
    ['live', 'LIVE'],
    ['unavailable', 'UNAVAILABLE'],
  ])('refuses a %s item after resolving it, and leaves staging empty', async (name, code) => {
    const s = setup();
    await s.start(`https://archive.org/details/nusic-${name}`);
    const job = await s.finished();
    expect(job).toMatchObject({ stage: 'failed', error: { code } });
    expect(s.rows).toHaveLength(1); // resolve only
    expect(readdirSync(s.root)).toEqual([]);
  });

  it('runs one download at a time; cancel stops it, and only while it can', async () => {
    const s = setup();
    await s.start('https://archive.org/details/nusic-stall');
    await vi.waitFor(() => {
      expect(s.jobs.at(-1)?.stage).toBe('downloading');
    });
    expect(await s.start(IA)).toMatchObject({ ok: false, error: { code: 'DOWNLOAD_BUSY' } });
    const id = s.jobs.at(-1)?.id ?? '';
    expect((await dispatch('downloads.cancel', { id }, 'menu')).ok).toBe(true);
    expect(await s.finished()).toMatchObject({ stage: 'canceled', error: null });
    expect(await dispatch('downloads.cancel', { id }, 'menu')).toMatchObject({
      ok: false,
      error: { code: 'DOWNLOAD_NOT_CANCELABLE' },
    });
    expect(readdirSync(s.root)).toEqual([]);
  });

  it('offline mode stops a running download', async () => {
    const s = setup();
    await s.start('https://archive.org/details/nusic-stall');
    await vi.waitFor(() => {
      expect(s.jobs.at(-1)?.stage).toBe('downloading');
    });
    s.service.offline();
    expect(await s.finished()).toMatchObject({ stage: 'failed', error: { code: 'NET_OFFLINE' } });
  });

  it('sends the user to fix what is missing: a folder, a tool, Deno for YouTube', async () => {
    const noFolder = setup({ managed: false });
    expect(await noFolder.start(IA)).toMatchObject({ error: { code: 'NO_MANAGED_FOLDER' } });
    expect(noFolder.views).toEqual(['folders']);

    const youtube = setup();
    expect(await youtube.start('https://www.youtube.com/watch?v=abc')).toMatchObject({
      error: { code: 'TOOL_MISSING', detail: 'Deno' },
    });
    expect(youtube.views).toEqual(['tools']);
    expect([youtube.jobs, youtube.rows]).toEqual([[], []]);
  });
});
