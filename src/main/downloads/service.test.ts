// The downloads service with the fake yt-dlp (ADR-100), the real ffmpeg and the tagger run
// in-process, through the real command dispatcher and a real database: the checks before a link is queued, the persisted
// queue, each job's pipeline and its guards, and what is left behind.
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { parseFile } from 'music-metadata';
import { describe, expect, it, vi } from 'vitest';
import { fakeTree, testFfmpegDir } from '../../../tests/fixtures/fake-tools/install';
import { inProcessTagger } from '../../../tests/fixtures/tagger';
import type { DownloadJob, JobStatus, QueueState } from '../../shared/downloads';
import type { FindResults } from '../../shared/find';
import type { ChosenOptions, Preview } from '../../shared/import';
import { err, ok } from '../../shared/result';
import type { ToolsStatus } from '../../shared/tools';
import { dispatch } from '../commands/dispatcher';
import { openDatabase } from '../db/database';
import { createNetClient, type NetLogRow, type Transport } from '../net/client';
import type { ToolBinary } from '../tools/discover';
import { defaultSettings } from '../../shared/settings';
import { createTaglibTagWriter } from '../tags/taglib-tag-writer';
import { createDownloads, type Downloads } from './service';

const ffmpegDir = testFfmpegDir();
const exe = (name: string): string => (process.platform === 'win32' ? `${name}.exe` : name);
const IA = 'https://archive.org/details/musopen-chopin/Prelude+Op.+28+no.+14.mp3';
const link = (scenario: string): string => `https://archive.org/details/nusic-${scenario}`;
const TERMINAL: JobStatus[] = ['done', 'failed', 'canceled', 'skipped_duplicate', 'needs_review'];
/**
 * vi.waitFor's 1 s default is too short where the fake yt-dlp starts slowly (Windows: a C#
 * launcher, then Node), so every wait here allows 20 s.
 */
const waitFor = (fn: () => void): Promise<void> =>
  vi.waitFor(fn, { timeout: 20_000, interval: 50 });

function setup(
  o: {
    managed?: boolean;
    accept?: boolean;
    deno?: boolean;
    dir?: string;
    stallMs?: number;
    hourly?: number;
    /** The tasks window's crop fails: it can't start, or it answers `timeout`. */
    art?: 'reject' | 'timeout';
    /** The HTTP client's transport; by default every request fails. */
    transport?: Transport;
  } = {},
) {
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), 'nusic-downloads-'));
  const userData = join(dir, 'userData');
  // Left by an earlier session: cleared at launch.
  mkdirSync(join(userData, 'staging', 'old'), { recursive: true });
  writeFileSync(join(userData, 'staging', 'old', 'x.part'), 'x');
  const root = join(dir, 'Music');
  mkdirSync(root, { recursive: true });
  const opened = openDatabase({
    file: join(userData, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(userData, 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const sqlite = opened.value.sqlite;
  sqlite
    .prepare("INSERT OR IGNORE INTO library_roots (id, path, mode) VALUES (1, ?, 'managed')")
    .run(root);

  const ytdlp = fakeTree(join(dir, 'tool'));
  const paths: Partial<Record<ToolBinary, string>> = {
    'yt-dlp': ytdlp,
    ...(ffmpegDir
      ? { ffmpeg: join(ffmpegDir, exe('ffmpeg')), ffprobe: join(ffmpegDir, exe('ffprobe')) }
      : {}),
    ...(o.deno ? { deno: '/opt/deno' } : {}),
  };
  const settings = new Map<string, unknown>([
    ...Object.entries(defaultSettings()),
    ['network.allowLocalSources', false],
    ['network.offline', false],
    ['downloads.noticeAccepted', o.accept !== false],
    ['downloads.concurrency', 2],
    ['downloads.hourlyLimit', o.hourly ?? 240],
    ['downloads.diskFloorMb', 100],
    ['downloads.lookalikes', 'ask'],
    ['downloads.paused', false],
  ]);
  /** Every state each job went through, in order. */
  const seen = new Map<string, JobStatus[]>();
  const latest = new Map<string, DownloadJob>();
  const queues: QueueState[] = [];
  const asked: string[] = [];
  const rows: NetLogRow[] = [];
  const views: string[] = [];
  const art: number[] = [];
  const outside = new Set<string>();
  const changed: ((id: string) => void)[] = [];
  const requests: string[] = [];
  const previews: Preview[] = [];
  const found: FindResults[] = [];
  const clips: (string | null)[] = [];
  /** Playlists created for imports, and the tracks appended to each (the next ID is 7). */
  const lists: { name: string; tracks: number[] }[] = [];
  const rootsAsked: (number | null)[] = [];
  /** Debug reports put on the clipboard. */
  const copied: string[] = [];
  const transport: Transport = (req) => {
    requests.push(req.url);
    return o.transport ? o.transport(req) : Promise.reject(new Error('no network in tests'));
  };
  const set = (id: string, value: unknown) => {
    settings.set(id, value);
    for (const f of changed) f(id);
    return Promise.resolve(ok(value));
  };
  const resolve = (b: ToolBinary) => {
    const p = paths[b];
    return Promise.resolve(p ? ok(p) : err('TOOL_NOT_INSTALLED', 'error.tool.notInstalled'));
  };
  const service: Downloads = createDownloads({
    userData,
    toolsReady: Promise.resolve(),
    sqlite,
    tagWriter: createTaglibTagWriter({
      spawn: inProcessTagger,
      roots: () => [root],
      staging: join(userData, 'staging'),
    }),
    // The tasks window's crop is an Electron page; here the thumbnail comes back as it is.
    squareArt: (bytes) => {
      art.push(bytes.byteLength);
      if (o.art === 'reject') return Promise.reject(new Error('tasks window closed before use'));
      if (o.art === 'timeout')
        return Promise.resolve({ id: randomUUID(), ok: false, reason: 'timeout' });
      return Promise.resolve({ id: randomUUID(), ok: true, side: 500, bytes });
    },
    tools: {
      resolve,
      status: () =>
        Promise.resolve({
          tools: [{ binaries: [{ binary: 'yt-dlp', found: { version: '2026.12.12' } }] }],
        } as unknown as ToolsStatus),
    },
    http: createNetClient({ transport, isOffline: () => false, sleep: () => Promise.resolve() }),
    playlists: {
      exists: (id) => lists[id - 7] !== undefined,
      create: (name) => lists.push({ name, tracks: [] }) + 6,
      append: (id, tracks) => lists[id - 7]?.tracks.push(...tracks),
    },
    previewed: (p) => previews.push(p),
    found: (r) => found.push(r),
    playClip: (url) => clips.push(url),
    library: {
      managedRoot: (id?: number | null) => {
        rootsAsked.push(id ?? null);
        return o.managed === false ? undefined : { id: 1, path: root, mode: 'managed' };
      },
      index: (rootId: number, rel: string) =>
        Promise.resolve(
          Number(
            sqlite
              .prepare(
                `INSERT INTO tracks (root_id, rel_path, size, mtime_ms, title, sort_key, duration_ms)
                 VALUES (?, ?, 1, 1, 't', 't', 32350)`,
              )
              .run(rootId, rel).lastInsertRowid,
          ),
        ),
    } as never,
    settings: { get: ((id: string) => settings.get(id)) as never, set },
    record: (r) => rows.push(r),
    ask: ({ message }) => {
      asked.push(message);
      return Promise.resolve(o.accept !== false);
    },
    notify: () => undefined,
    publish: (jobs) => {
      for (const j of jobs) {
        const states = seen.get(j.id) ?? [];
        if (states.at(-1) !== j.status) states.push(j.status);
        seen.set(j.id, states);
        latest.set(j.id, j);
      }
    },
    publishQueue: (q) => queues.push(q),
    nav: (v) => views.push(v),
    about: () => ({
      name: 'Nusic',
      version: '0.0.1',
      flavor: 'dev',
      electron: '45',
      chrome: '144',
      node: '24',
      platform: process.platform,
      arch: process.arch,
    }),
    copy: (text) => {
      copied.push(text);
      return Promise.resolve();
    },
    outside,
    lookup: () => Promise.resolve(['207.241.224.2']),
    spacing: { minMs: 0, maxMs: 0 },
    ...(o.stallMs ? { timeouts: { resolveMs: 10_000, stallMs: o.stallMs, ppMinMs: 10_000 } } : {}),
  });
  changed.push((id) => {
    service.settingChanged(id);
  });
  const start = (url: string, options?: ChosenOptions, entries?: string[]) =>
    dispatch(
      'downloads.start',
      { url, ...(options ? { options } : {}), ...(entries ? { entries } : {}) },
      'menu',
    );
  const lookUp = (url: string, dropped?: boolean) =>
    dispatch('import.lookUp', { url, ...(dropped ? { dropped } : {}) }, 'menu');
  const jobs = (): DownloadJob[] => service.list().jobs;
  const only = (): DownloadJob => {
    const all = jobs();
    if (all.length !== 1) throw new Error(`expected one job, got ${String(all.length)}`);
    return all[0] as DownloadJob;
  };
  /** Waits until every job has ended (or `until` holds), and staging is empty. */
  const settle = async (until?: () => boolean): Promise<DownloadJob[]> => {
    await waitFor(() => {
      expect(until ? until() : jobs().every((j) => TERMINAL.includes(j.status))).toBe(true);
    });
    await waitFor(() => {
      expect(readdirSync(join(userData, 'staging'))).toEqual([]);
    });
    return jobs();
  };
  const statusOf = (id: string) => jobs().find((j) => j.id === id)?.status;
  return {
    dir,
    userData,
    root,
    sqlite,
    service,
    settings,
    set,
    seen,
    latest,
    queues,
    asked,
    rows,
    views,
    art,
    outside,
    requests,
    previews,
    found,
    clips,
    lists,
    rootsAsked,
    copied,
    start,
    lookUp,
    jobs,
    only,
    settle,
    statusOf,
  };
}

/** Each run of the fake yt-dlp: `<pid> <mode> <args…>`. */
const runs = (userData: string): string[] => {
  const file = join(userData, 'toolhome', 'fake-yt-dlp.log');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
};

const files = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.mp3'))
    .sort();

describe.skipIf(!ffmpegDir)('downloads service', () => {
  it('a job walks every state into the library, with each yt-dlp run in Network Activity', async () => {
    const s = setup();
    s.settings.set('downloads.noticeAccepted', false);
    expect(await s.start(IA)).toEqual({ ok: true, value: {} });
    const [job] = await s.settle();
    expect(job).toMatchObject({ status: 'done', title: 'Prelude Op. 28 no. 14', error: null });
    expect(s.seen.get(job?.id ?? '')).toEqual([
      'queued',
      'resolving',
      'downloading',
      'postprocessing',
      'tagging',
      'filing',
      'indexing',
      'done',
    ]);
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
        track_id: job?.trackId,
        kind: 'internet-archive',
        source_id: 'musopen-chopin/Prelude Op. 28 no. 14.mp3',
        tool_version: '2026.12.12',
      },
    ]);
    expect(s.asked).toEqual(['Before you download']);
    expect(s.settings.get('downloads.noticeAccepted')).toBe(true);
    expect(s.queues.at(-1)).toMatchObject({ paused: false, offline: false, hourly: 240 });

    // The same song again is a duplicate (phase-2 §2.3); "Download anyway" downloads it.
    await s.start(IA);
    const dup = (await s.settle()).at(-1);
    expect(dup).toMatchObject({
      status: 'skipped_duplicate',
      error: { code: 'DUPLICATE' },
      trackId: job?.trackId,
    });
    expect(s.rows).toHaveLength(3); // resolved, not downloaded
    expect((await dispatch('downloads.retry', { id: dup?.id ?? '' }, 'menu')).ok).toBe(true);
    await s.settle();
    expect(s.statusOf(dup?.id ?? '')).toBe('done');
    expect(files(s.root)).toHaveLength(2);
  });

  it('post-processing: tags parsed from the title, the thumbnail as cover, the naming templates', async () => {
    const s = setup();
    await s.start('https://archive.org/details/nusic-song');
    const [song] = await s.settle();
    expect(song).toMatchObject({
      status: 'done',
      title: 'Song of Tests',
      artist: 'Nusic Test Band, Guest Singer',
    });
    // Singles: {artist}/Singles/{title}.{ext}, MP3 by default.
    const mp3 = join(s.root, 'Nusic Test Band', 'Singles', 'Song of Tests.mp3');
    const m = await parseFile(mp3);
    expect([m.common.title, m.common.artists, m.common.album]).toEqual([
      'Song of Tests',
      ['Nusic Test Band', 'Guest Singer'],
      undefined,
    ]);
    // The thumbnail went to the tasks window (here it comes back as it was) and into the file.
    expect(s.art).toEqual([m.common.picture?.[0]?.data.byteLength]);
    expect(m.native['ID3v2.4']?.find((t) => t.id === 'TXXX:NUSIC_SOURCE')?.value).toBe(
      'https://archive.org/details/nusic-song',
    );
    const args = readFileSync(join(s.userData, 'toolhome', 'fake-yt-dlp.log'), 'utf8')
      .trim()
      .split('\n')
      .filter((l) => l.split(' ')[1] === 'download')
      .at(-1);
    expect(args).toContain('--audio-format mp3 --audio-quality 0');

    // Original, chosen before queueing: the album track stays AAC in M4A, filed by the album
    // template, and a later change of the setting doesn't touch a queued job (ADR-121).
    await s.set('downloads.format', 'original');
    await s.set('tags.writeSource', false);
    await s.start('https://archive.org/details/nusic-album');
    await s.set('downloads.format', 'mp3');
    const album = (await s.settle()).at(-1);
    expect(album?.status).toBe('done');
    const m4a = join(s.root, 'Nusic Test Band', 'Generated Album', '03 - Third Song.m4a');
    const a = await parseFile(m4a);
    expect([a.common.album, a.common.albumArtist, a.common.trackNumber, a.common.year]).toEqual([
      'Generated Album',
      'Nusic Test Band',
      3,
      2024,
    ]);
    expect(a.common.genres).toEqual(['Test', 'Electronic']);
    expect(a.common.picture).toHaveLength(1);
    expect(files(s.root)).toHaveLength(1);
  });

  it('a thumbnail the tasks window could not crop still ends done, without it (ADR-123)', async () => {
    for (const art of ['reject', 'timeout'] as const) {
      const s = setup({ art });
      await s.start('https://archive.org/details/nusic-song');
      expect((await s.settle()).at(-1)?.status, art).toBe('done');
      expect(s.art, art).toHaveLength(1);
      const m = await parseFile(join(s.root, 'Nusic Test Band', 'Singles', 'Song of Tests.mp3'));
      expect(m.common.title).toBe('Song of Tests');
      expect(m.common.picture?.[0]?.data.byteLength, art).not.toBe(s.art[0]);
    }
  });

  it('declining the legal notice queues nothing, and asks again next time', async () => {
    const s = setup({ accept: false });
    expect((await s.start(IA)).ok).toBe(true);
    expect((await s.start(IA)).ok).toBe(true);
    expect(s.asked).toEqual(['Before you download', 'Before you download']);
    expect([s.jobs(), s.rows]).toEqual([[], []]);
  });

  it('a link from outside asks natively before anything is queued', async () => {
    const s = setup({ accept: false });
    s.outside.add(IA);
    await s.start(IA);
    expect(s.asked).toEqual(['Download this link?']);
    expect(s.jobs()).toEqual([]);
  });

  it.each([
    ['playlist', 'PLAYLIST'],
    ['live', 'LIVE'],
    ['unavailable', 'UNAVAILABLE'],
  ])(
    'fails a %s item after resolving it, keeps its log, and leaves staging empty',
    async (name, code) => {
      const s = setup();
      await s.start(link(name));
      const job = (await s.settle())[0];
      expect(job).toMatchObject({ status: 'failed', error: { code } });
      expect(s.rows).toHaveLength(1); // resolve only
      expect(readdirSync(s.root)).toEqual([]);
      if (name === 'unavailable')
        expect(s.service.log({ id: job?.id ?? '' })).toEqual([
          expect.stringContaining('HTTP Error 404: Not Found'),
        ]);
    },
  );

  it('queues many, runs at most the cap at once, and cancels queued and running jobs', async () => {
    const s = setup();
    for (let i = 1; i <= 4; i++) await s.start(link(`slow-${String(i)}`));
    await s.start(link('stall'));
    const ids = s.jobs().map((j) => j.id);
    expect(ids).toHaveLength(5);
    // Cancel the last one while it waits.
    expect((await dispatch('downloads.cancel', { id: ids[4] ?? '' }, 'menu')).ok).toBe(true);
    let most = 0;
    await s.settle(() => {
      const working = s.jobs().filter((j) => !TERMINAL.includes(j.status) && j.status !== 'queued');
      most = Math.max(most, working.length);
      return s.jobs().every((j) => TERMINAL.includes(j.status));
    });
    expect(most).toBe(2);
    expect(s.jobs().map((j) => j.status)).toEqual(['done', 'done', 'done', 'done', 'canceled']);
    expect(files(s.root)).toEqual(
      [1, 2, 3, 4].map((n) => join('aaron@musopen.org', 'Singles', `Prelude ${String(n)}.mp3`)),
    );
    expect(await dispatch('downloads.cancel', { id: ids[0] ?? '' }, 'menu')).toMatchObject({
      ok: false,
      error: { code: 'DOWNLOAD_NOT_CANCELABLE' },
    });

    // A running download: cancel kills it, and nothing reaches the library.
    await s.start(link('stall-9'));
    const stall = s.jobs().at(-1)?.id ?? '';
    await waitFor(() => {
      expect(s.statusOf(stall)).toBe('downloading');
    });
    expect((await dispatch('downloads.cancel', { id: stall }, 'menu')).ok).toBe(true);
    await s.settle();
    expect(s.latest.get(stall)).toMatchObject({ status: 'canceled', error: null });
    expect(files(s.root)).toHaveLength(4);
  });

  it('pause sends running downloads back to the queue; resume finishes them', async () => {
    const s = setup();
    for (let i = 1; i <= 3; i++) await s.start(link(`slow-${String(i)}`));
    await waitFor(() => {
      expect(s.jobs().filter((j) => j.status === 'downloading')).toHaveLength(2);
    });
    expect((await dispatch('downloads.pause', {}, 'menu')).ok).toBe(true);
    await s.settle(() => s.jobs().every((j) => j.status === 'queued'));
    expect(s.queues.at(-1)?.paused).toBe(true);
    await new Promise((r) => setTimeout(r, 500));
    expect(s.jobs().map((j) => j.status)).toEqual(['queued', 'queued', 'queued']);
    // The interrupted ones kept their places.
    expect(s.jobs().map((j) => j.title)).toEqual(['Prelude 1', 'Prelude 2', null]);

    expect((await dispatch('downloads.resume', {}, 'menu')).ok).toBe(true);
    await s.settle();
    expect(s.jobs().map((j) => j.status)).toEqual(['done', 'done', 'done']);
  });

  it('offline mode sends a running download back to the queue until it is off again', async () => {
    const s = setup();
    await s.start(link('slow-1'));
    await waitFor(() => {
      expect(s.only().status).toBe('downloading');
    });
    await s.set('network.offline', true);
    await s.settle(() => s.only().status === 'queued');
    expect(s.queues.at(-1)?.offline).toBe(true);
    await s.set('network.offline', false);
    await s.settle();
    expect(s.only().status).toBe('done');
  });

  it('a restart resumes the queue: mid-flight jobs start again with fresh staging', async () => {
    const first = setup();
    for (let i = 1; i <= 3; i++) await first.start(link(`slow-${String(i)}`));
    await waitFor(() => {
      expect(first.jobs().filter((j) => j.status === 'downloading')).toHaveLength(2);
    });
    // Quit as main does it: the database closes first, then the processes die. The aborted jobs
    // settle after that and must not touch it (Vitest fails on an unhandled rejection).
    first.sqlite.close();
    first.service.stop();
    await waitFor(() => {
      expect(readdirSync(join(first.userData, 'staging'))).toEqual([]);
    });
    await new Promise((r) => setTimeout(r, 200));
    const after = new Database(join(first.userData, 'library.sqlite'), { readonly: true });
    expect(
      after.prepare("SELECT COUNT(*) AS n FROM download_jobs WHERE status = 'downloading'").get(),
    ).toEqual({ n: 2 }); // the rows stay as they were
    after.close();

    const second = setup({ dir: first.dir });
    await second.settle();
    expect(second.jobs().map((j) => j.status)).toEqual(['done', 'done', 'done']);
    // Each one ran from the start again.
    for (const j of second.jobs()) expect(second.seen.get(j.id)?.[0]).toBe('resolving');
    expect(files(second.root)).toHaveLength(3);
    expect(readdirSync(join(second.root, '..', 'userData', 'staging'))).toEqual([]);
  });

  it('retries a failure; "retry all failed" requeues every failed job', async () => {
    const s = setup();
    await s.start(link('flaky-1'));
    await s.start(link('flaky-2'));
    const failed = await s.settle();
    expect(failed.map((j) => j.error?.code)).toEqual(['HTTP_403', 'HTTP_403']);
    expect((await dispatch('downloads.retry', { id: failed[0]?.id ?? '' }, 'menu')).ok).toBe(true);
    await s.settle();
    expect(s.statusOf(failed[0]?.id ?? '')).toBe('done');
    expect((await dispatch('downloads.retryFailed', {}, 'menu')).ok).toBe(true);
    await s.settle();
    expect(s.jobs().map((j) => j.status)).toEqual(['done', 'done']);
    expect(await dispatch('downloads.retry', { id: failed[0]?.id ?? '' }, 'menu')).toMatchObject({
      ok: false,
      error: { code: 'DOWNLOAD_NOT_RETRYABLE' },
    });
  });

  it("a failed job's debug report has the versions, both commands and the log", async () => {
    const s = setup();
    await s.start(link('forbidden'));
    const [job] = await s.settle();
    expect(job?.error?.code).toBe('HTTP_403');
    expect((await dispatch('downloads.copyReport', { id: job?.id ?? '' }, 'menu')).ok).toBe(true);
    const report = s.copied.at(-1) ?? '';
    expect(report).toMatch(/^Nusic debug report, \d{4}-/);
    expect(report).toContain('  yt-dlp 2026.12.12');
    expect(report).toContain('Download\n');
    expect(report).toContain('  Status: failed, HTTP_403\n  Attempts: 1');
    // The resolve, then the download, each as it ran.
    const commands = report.split('\n').filter((l) => l.startsWith('  yt-dlp --'));
    expect(commands).toHaveLength(2);
    expect(commands[0]).toContain(' -J -- ');
    expect(commands[1]).toContain(' --no-quiet -- ');
    expect(report).toContain('HTTP Error 403: Forbidden');
    expect(await dispatch('downloads.copyReport', { id: 'nope' }, 'menu')).toMatchObject({
      ok: false,
    });
  });

  it('"Raise the limit and retry": a job over the size cap retries with a larger one', async () => {
    const s = setup();
    await s.start(link('toolarge'));
    const [job] = await s.settle();
    expect(job?.error?.code).toBe('TOO_LARGE');
    await dispatch('downloads.retry', { id: job?.id ?? '' }, 'menu');
    await s.settle(() => s.only().attempts === 1 && s.only().status === 'failed');
    const caps = runs(s.userData)
      .map((l) => l.split(' '))
      .filter((r) => r[1] === 'download')
      .map((r) => Number(r[r.indexOf('--max-filesize') + 1]));
    expect(caps).toHaveLength(2);
    expect(caps[1]).toBeGreaterThan(caps[0] ?? Infinity); // half the free space, here
  });

  it('a bot check pauses the site and keeps its jobs queued; a stall is retried by itself', async () => {
    const s = setup();
    await s.start(link('botcheck'));
    await s.start(link('slow-1'));
    const [bot, other] = s.jobs();
    await s.settle(
      () => bot?.id !== undefined && s.latest.get(bot.id)?.error?.code === 'YT_BOT_CHECK',
    );
    // The site's other download goes back to its place too, instead of holding a slot.
    await s.settle(() => s.statusOf(other?.id ?? '') === 'queued');
    expect(s.jobs()).toMatchObject([
      { status: 'queued', attempts: 0, error: { code: 'YT_BOT_CHECK' } },
      { status: 'queued', error: null },
    ]);
    const site = s.queues.at(-1)?.sources.find((x) => x.bucket === 'internet-archive');
    expect(site?.resumeAt).toBeGreaterThan(Date.now() + 2 * 60_000);
    expect(Number.isInteger(site?.resumeAt)).toBe(true);
    expect(site?.etaS).toBeGreaterThan(2 * 60);
    const runs = s.rows.length;
    await new Promise((r) => setTimeout(r, 500));
    expect(s.rows).toHaveLength(runs); // nothing more until the pause ends

    const stalled = setup({ stallMs: 500 });
    await stalled.start(link('stall'));
    await stalled.settle(() => stalled.only().error?.code === 'TIMEOUT');
    const job = stalled.only();
    expect(job).toMatchObject({ status: 'queued', attempts: 1 });
    expect(stalled.sqlite.prepare('SELECT next_attempt_at AS t FROM download_jobs').get()).toEqual({
      t: expect.any(Number) as number,
    });
    const { t } = stalled.sqlite
      .prepare('SELECT next_attempt_at AS t FROM download_jobs')
      .get() as {
      t: number;
    };
    expect(t - Date.now()).toBeGreaterThan(10_000);
    expect(Number.isInteger(t)).toBe(true);
  });

  it('after a restart, the last hour of yt-dlp runs still counts against the budget', async () => {
    const first = setup();
    const run = first.sqlite.prepare(
      "INSERT INTO net_log (at, host, purpose, bytes_out, bytes_in, status) VALUES (?, 'archive.org', 'yt-dlp', 0, 0, NULL)",
    );
    for (let i = 0; i < 12; i++) run.run(Date.now() - 60_000 + i);
    first.sqlite.close();
    first.service.stop();

    // 12 an hour, and 12 runs a minute ago: the next waits about an hour.
    const second = setup({ dir: first.dir, hourly: 12 });
    await second.start(link('slow-1'));
    await new Promise((r) => setTimeout(r, 500));
    expect(second.only().status).toBe('queued');
    expect(second.rows).toEqual([]);
    expect(second.queues.at(-1)?.sources[0]?.etaS).toBeGreaterThan(50 * 60);
    second.service.stop();
  });

  it('asks before a long item or a lookalike; skips excluded sources; remembers the choice', async () => {
    const s = setup();
    await s.start(link('long'));
    expect((await s.settle())[0]).toMatchObject({
      status: 'needs_review',
      error: { code: 'LONG_ITEM' },
    });

    // A song with the same title and artist, 1 s longer, already in the library.
    s.sqlite.exec(`
      INSERT INTO artists (id, name, name_norm, sort_key) VALUES (1, 'aaron@musopen.org', 'a', 'a');
      INSERT INTO tracks (id, root_id, rel_path, size, mtime_ms, title, sort_key, duration_ms)
        VALUES (99, 1, 'x.mp3', 1, 1, 'Prelude 5', 'prelude 5', 33350);
      INSERT INTO track_artists (track_id, artist_id, role, position) VALUES (99, 1, 'primary', 0);
      INSERT INTO excluded_sources (kind, source_id, reason, at)
        VALUES ('internet-archive', 'nusic-6', 'deleted', 1);
    `);
    await s.start(link('slow-5'));
    await s.start(link('slow-6'));
    const [, like, excluded] = await s.settle();
    expect(like).toMatchObject({
      status: 'needs_review',
      error: { code: 'LOOKALIKE' },
      trackId: 99,
    });
    expect(excluded).toMatchObject({ status: 'skipped_duplicate', error: { code: 'EXCLUDED' } });

    // "Remember my choice": skip lookalikes from now on.
    await s.set('downloads.lookalikes', 'skip');
    await dispatch('downloads.cancel', { id: like?.id ?? '' }, 'menu');
    expect(s.statusOf(like?.id ?? '')).toBe('canceled');
    await s.start(link('slow-5'));
    const skipped = (await s.settle()).at(-1);
    expect(skipped).toMatchObject({ status: 'skipped_duplicate', error: { code: 'LOOKALIKE' } });
    // "Download anyway" answers the question for that job.
    await dispatch('downloads.retry', { id: skipped?.id ?? '' }, 'menu');
    await s.settle();
    expect(s.statusOf(skipped?.id ?? '')).toBe('done');
  });

  it('checks free space against the floor, then pauses the queue', async () => {
    const s = setup();
    s.settings.set('downloads.diskFloorMb', 1_000_000); // a terabyte must stay free
    s.settings.set('downloads.concurrency', 1);
    await s.start(link('slow-1'));
    await s.start(link('slow-2'));
    await s.settle(() => s.jobs()[0]?.status === 'failed');
    expect(s.jobs()[0]?.error?.code).toBe('DISK_FULL');
    expect(s.settings.get('downloads.paused')).toBe(true);
    expect(s.jobs()[1]?.status).toBe('queued');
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
    expect([youtube.jobs(), youtube.rows]).toEqual([[], []]);
  });

  it('moves a queued job ahead of another', async () => {
    const s = setup();
    await dispatch('downloads.pause', {}, 'menu');
    for (let i = 1; i <= 3; i++) await s.start(link(`slow-${String(i)}`));
    const [a, , c] = s.jobs();
    expect(
      (await dispatch('downloads.move', { id: c?.id ?? '', before: a?.id ?? '' }, 'menu')).ok,
    ).toBe(true);
    expect(s.jobs().map((j) => j.url.slice(-1))).toEqual(['3', '1', '2']);
    // The same link again while it waits would download twice.
    expect(await s.start(link('slow-1'))).toMatchObject({ error: { code: 'DOWNLOAD_PENDING' } });
    expect(s.jobs()).toHaveLength(3);
    expect(await dispatch('downloads.move', { id: 'nope', before: null }, 'menu')).toMatchObject({
      ok: false,
      error: { code: 'DOWNLOAD_NOT_MOVABLE' },
    });
  });
});

// The import sheet's side in main (phase-2 §2.5): look-ups for preview cards, playlists, options.
describe.skipIf(!ffmpegDir)('imports', () => {
  const MB_SEARCH = readFileSync(
    join(import.meta.dirname, '../../../tests/fixtures/musicbrainz/recording-maple-leaf-rag.json'),
  );

  it('looks a playlist up into a preview, with entries already in the library marked', async () => {
    const s = setup();
    expect(await s.lookUp(link('ia-chopin'))).toEqual({ ok: true, value: {} });
    const [first] = s.previews;
    expect(first).toMatchObject({
      link: link('ia-chopin'),
      url: link('ia-chopin'),
      source: 'internet-archive',
      experimental: false,
      title: 'Musopen - The Complete Chopin Collection',
      uploader: 'aaron@musopen.org',
      tags: null,
      count: 104,
      skipped: 0,
      thumb: null,
    });
    expect(first?.entries).toHaveLength(104);
    // Internet Archive entries link the item page for their file, as single links do (ADR-132).
    const prelude = first?.entries.find((e) => e.title === 'Prelude Op. 28 no. 14');
    expect(prelude).toEqual({
      url: 'https://archive.org/details/musopen-chopin/Prelude%20Op.%2028%20no.%2014.mp3',
      title: 'Prelude Op. 28 no. 14',
      durationS: null,
      inLibrary: false,
    });
    expect(first?.entries.some((e) => e.inLibrary)).toBe(false);
    // One yt-dlp run, in Network Activity and against the budget; nothing else.
    expect(s.rows.map((r) => [r.host, r.purpose])).toEqual([['archive.org', 'yt-dlp']]);
    expect(runs(s.userData).map((l) => l.split(' ')[1])).toEqual(['resolve']);
    expect(s.jobs()).toEqual([]);

    await s.start(prelude?.url ?? '');
    expect((await s.settle())[0]?.status).toBe('done');
    await s.lookUp(link('ia-chopin'));
    const again = s.previews
      .at(-1)
      ?.entries.filter((e) => e.inLibrary)
      .map((e) => e.title);
    expect(again).toEqual(['Prelude Op. 28 no. 14']);
    expect(readdirSync(join(s.userData, 'staging'))).toEqual([]);
  });

  it('queues the entries chosen, with the options chosen, into a new playlist', async () => {
    const s = setup();
    s.settings.set('downloads.concurrency', 1);
    await s.lookUp(link('ia-chopin'));
    const entries = s.previews[0]?.entries.slice(0, 2).map((e) => e.url) ?? [];
    await s.start(
      link('ia-chopin'),
      { template: '{album|artist} - {title}.{ext}', playlist: { name: 'Chopin' } },
      [...entries, entries[0] ?? '', 'https://example.com/elsewhere', 'file:///etc/passwd'],
    );
    // The same entry twice is queued once.
    expect(s.jobs().map((j) => j.url)).toEqual(entries);
    const done = await s.settle();
    // Every entry here replays the same capture: the second is the first again.
    expect(done.map((j) => j.status)).toEqual(['done', 'skipped_duplicate']);
    expect(files(s.root)).toEqual(['aaron@musopen.org - Prelude Op. 28 no. 14.mp3']);
    expect(s.lists).toEqual([{ name: 'Chopin', tracks: [done[0]?.trackId] }]);
    expect(s.asked).toEqual([]);

    // An existing playlist by ID; one that is gone takes none. The folder is the one chosen.
    await s.start(link('song'), { playlist: { id: 7 }, rootId: 5 });
    await s.start(link('album'), { playlist: { id: 99 } });
    const more = await s.settle();
    const song = more.find((j) => j.url === link('song'));
    expect(s.lists).toEqual([{ name: 'Chopin', tracks: [done[0]?.trackId, song?.trackId] }]);
    expect(s.rootsAsked).toContain(5);
  });

  it('a bot check during a look-up pauses the site; look-ups wait for it no longer', async () => {
    const s = setup();
    const r = await s.lookUp(link('busy'));
    expect(r.ok || r.error.code).toBe('YT_BOT_CHECK');
    const before = runs(s.userData).length;
    const again = await s.lookUp(link('song'));
    expect(again.ok || again.error.code).toBe('RATE_LIMITED');
    expect(runs(s.userData)).toHaveLength(before);
    // With nothing queued, the paused site is still listed: a card says when to try again.
    const site = s.queues.at(-1)?.sources.find((x) => x.bucket === 'internet-archive');
    expect(site).toMatchObject({ queued: 0, running: 0 });
    expect(site?.resumeAt).toBeGreaterThan(Date.now());
  });

  it("a failed look-up keeps its log and command for the card's Details and debug report", async () => {
    const s = setup();
    const url = link('unavailable');
    expect((await s.lookUp(url)).ok).toBe(false);
    expect(s.service.log({ link: url })).toEqual([expect.stringContaining('HTTP Error 404')]);
    expect((await dispatch('downloads.copyReport', { link: url }, 'menu')).ok).toBe(true);
    const report = s.copied.at(-1) ?? '';
    expect(report).toContain('Look-up\n');
    expect(report).toContain(`  Link: ${url}`);
    expect(report).toContain('  Status: failed, UNAVAILABLE');
    expect(report).toMatch(/\n {2}yt-dlp --ignore-config .* -J -- https:\/\/archive\.org/);
    expect(report).toContain('HTTP Error 404: Not Found');
    // A look-up that then works has nothing left to report.
    expect((await s.lookUp(IA)).ok).toBe(true);
    expect(await dispatch('downloads.copyReport', { link: IA }, 'menu')).toMatchObject({
      ok: false,
      error: { code: 'REPORT_UNKNOWN' },
    });
  });

  it('asks natively before looking up a link from outside or dropped; no is "declined"', async () => {
    const s = setup({ accept: false });
    s.outside.add(IA);
    for (const [url, dropped] of [
      [IA, false],
      [link('song'), true],
    ] as const) {
      const r = await s.lookUp(url, dropped);
      expect(r.ok || r.error.code).toBe('DECLINED');
    }
    expect(s.asked).toEqual(['Look up this link?', 'Look up this link?']);
    expect([s.previews, s.rows, runs(s.userData)]).toEqual([[], [], []]);

    // Confirmed once, the link isn't asked about again when it downloads.
    const yes = setup();
    yes.outside.add(IA);
    await yes.lookUp(IA);
    await yes.start(yes.previews[0]?.url ?? '');
    expect((await yes.settle())[0]?.status).toBe('done');
    expect(yes.asked).toEqual(['Look up this link?']);
  });

  it('"Other (experimental)" asks once per link; streaming services are refused outright', async () => {
    const s = setup({ accept: false });
    const other = 'https://music.example.org/nusic-song';
    expect((await s.lookUp(other)).ok || 'declined').toBe('declined');
    expect(s.asked).toEqual(['Try this site?']);
    expect(runs(s.userData)).toEqual([]);

    const yes = setup();
    await yes.lookUp(other);
    expect(yes.previews[0]).toMatchObject({ source: 'other', experimental: true });
    await yes.start(yes.previews[0]?.url ?? '');
    expect((await yes.settle())[0]?.status).toBe('done');
    expect(yes.asked).toEqual(['Try this site?']);

    for (const url of [
      'https://open.spotify.com/track/abc',
      'https://music.apple.com/us/album/1',
    ]) {
      for (const r of [await yes.lookUp(url), await yes.start(url)])
        expect(r.ok || r.error.code).toBe('IMPORT_URL_STREAMING');
    }
  });

  it('splits a video by its chapters into numbered album tracks, each its own source', async () => {
    const s = setup();
    await s.lookUp(link('chapters'));
    expect(s.previews[0]).toMatchObject({
      chapters: 3,
      tags: { title: 'Generated Suite', album: null },
      chapterTags: { title: 'Opening', album: 'Generated Suite', track: 1, trackTotal: 3 },
    });
    await s.start(link('chapters'), { splitChapters: true });
    const [job] = await s.settle();
    expect(job).toMatchObject({ status: 'done', title: 'Generated Suite' });
    expect(files(s.root)).toEqual(
      ['01 - Opening.mp3', '02 - Middle Part.mp3', '03 - Finale.mp3'].map((f) =>
        join('Nusic Test Band', 'Generated Suite', f),
      ),
    );
    const m = await parseFile(
      join(s.root, 'Nusic Test Band', 'Generated Suite', '02 - Middle Part.mp3'),
    );
    expect([m.common.title, m.common.album, m.common.trackNumber, m.common.trackTotal]).toEqual([
      'Middle Part',
      'Generated Suite',
      2,
      3,
    ]);
    expect(
      s.sqlite.prepare('SELECT source_id FROM track_sources ORDER BY source_id').pluck().all(),
    ).toEqual(['nusicChapters#1', 'nusicChapters#2', 'nusicChapters#3']);
    const args = runs(s.userData).filter((l) => l.split(' ')[1] === 'download');
    expect(args.at(-1)).toContain('--split-chapters');

    // The same video again is a duplicate of its first chapter.
    await s.start(link('chapters'), { splitChapters: true });
    expect((await s.settle()).at(-1)?.status).toBe('skipped_duplicate');
    await s.lookUp(link('chapters'));
    expect(s.previews.at(-1)?.inLibrary).toBe(true);
  });

  it('without the option, a video with chapters stays one file', async () => {
    const s = setup();
    await s.start(link('chapters'));
    expect((await s.settle())[0]?.status).toBe('done');
    expect(files(s.root)).toEqual([join('Nusic Test Band', 'Singles', 'Generated Suite.mp3')]);
  });

  it('asks MusicBrainz and the Cover Art Archive only when the import says so', async () => {
    const jpeg = readFileSync(
      join(import.meta.dirname, '../../../tests/fixtures/generated/audio/cover.jpg'),
    );
    const transport: Transport = (req) => {
      const host = new URL(req.url).hostname;
      const reply = (status: number, body: Uint8Array, headers: Record<string, string> = {}) =>
        Promise.resolve({
          status,
          headers,
          body: (async function* () {
            await Promise.resolve();
            yield body;
          })(),
        });
      if (host === 'musicbrainz.org') return reply(200, MB_SEARCH);
      if (host === 'coverartarchive.org')
        return reply(307, new Uint8Array(), { location: 'https://ia800.us.archive.org/x.jpg' });
      return reply(200, jpeg);
    };
    const off = setup({ transport });
    await off.start(link('maple'));
    expect((await off.settle())[0]?.status).toBe('done');
    expect(off.requests).toEqual([]);

    const s = setup({ transport });
    await s.lookUp(link('maple'));
    // The preview's thumbnail came through the client and is served as nusic-media.
    await waitFor(() => {
      expect(s.previews.at(-1)?.thumb).toMatch(/^nusic-media:\/\/thumb\/[0-9a-f]{64}\/jpg$/);
    });
    const thumb = s.previews.at(-1)?.thumb?.replace('nusic-media://thumb/', '') ?? '';
    expect(s.service.thumb(thumb)).not.toBeNull();
    await s.start(link('maple'), { musicbrainz: true });
    expect((await s.settle())[0]?.status).toBe('done');
    expect(s.requests.map((u) => new URL(u).hostname)).toEqual([
      'i.ytimg.com',
      'musicbrainz.org',
      'coverartarchive.org',
      'ia800.us.archive.org',
    ]);
    const [file] = files(s.root);
    expect(file).toBe(
      join(
        'Scott Joplin',
        'The Entertainer - The Very Best of Scott Joplin',
        '03 - Maple Leaf Rag.mp3',
      ),
    );
    const m = await parseFile(join(s.root, file ?? ''));
    expect([
      m.common.trackNumber,
      m.common.trackTotal,
      m.common.discNumber,
      m.common.discTotal,
    ]).toEqual([3, 67, 1, 1]);
    // The Cover Art Archive's front, squared by the tasks window (here: as it came).
    expect(m.common.picture?.[0]?.data.byteLength).toBe(jpeg.byteLength);
  });

  it('cuts SponsorBlock segments only for YouTube, and logs the contact', async () => {
    const s = setup({ deno: true });
    s.settings.set('downloads.sponsorblock', true);
    const last = (): string | undefined =>
      runs(s.userData)
        .filter((l) => l.split(' ')[1] === 'download')
        .at(-1);
    await s.start(link('song'));
    await s.settle();
    expect(last()).toContain('--no-sponsorblock');
    s.sqlite.exec('DELETE FROM track_sources');
    await s.start('https://www.youtube.com/watch?v=nusic-song');
    expect((await s.settle()).map((j) => j.status)).toEqual(['done', 'done']);
    expect(last()).toContain('--sponsorblock-remove music_offtopic');
    expect(s.rows.filter((r) => r.host === 'sponsor.ajay.app')).toHaveLength(1);
    // Not with chapters: cutting first would drop or shorten them (ADR-137).
    await s.start('https://www.youtube.com/watch?v=nusic-chapters', { splitChapters: true });
    expect((await s.settle()).at(-1)?.status).toBe('done');
    expect(last()).toContain('--split-chapters');
    expect(last()).toContain('--no-sponsorblock');
    expect(s.rows.filter((r) => r.host === 'sponsor.ajay.app')).toHaveLength(1);
  });
});

// Find music (phase-2 §2.6): the candidate search and the preview clips, against the search the
// fake yt-dlp replays (ok.search, captured from yt-dlp 2026.12.12; ADR-144).
describe.skipIf(!ffmpegDir)('find music', () => {
  const runs = (userData: string, mode: string): string[] => {
    const file = join(userData, 'toolhome', 'fake-yt-dlp.log');
    return existsSync(file)
      ? readFileSync(file, 'utf8')
          .trim()
          .split('\n')
          .filter((l) => l.split(' ')[1] === mode)
      : [];
  };
  const search = (query: string) => dispatch('find.search', { query }, 'menu');
  const preview = (id: string) => dispatch('find.preview', { id }, 'menu');

  it('runs one search with both queries, without Deno, ranks it, then adds thumbnails', async () => {
    const s = setup();
    expect(await search('daft punk get lucky')).toEqual({ ok: true, value: {} });
    const [ran, ...more] = runs(s.userData, 'search');
    expect(more).toEqual([]);
    expect(ran).toContain(
      '--no-js-runtimes --cache-dir ' +
        `${join(s.userData, 'cache', 'yt-dlp')} --socket-timeout 30 ` +
        '--extractor-args youtubetab:skip=webpage --flat-playlist -J -- ' +
        'ytsearch10:daft punk get lucky "provided to youtube by" ytsearch10:daft punk get lucky',
    );
    // Two targets, two requests: two tokens and two Network Activity rows (ADR-111).
    expect(s.rows.map((r) => [r.host, r.purpose])).toEqual([
      ['www.youtube.com', 'yt-dlp'],
      ['www.youtube.com', 'yt-dlp'],
    ]);
    const [first] = s.found;
    expect(first?.query).toBe('daft punk get lucky');
    expect(first?.candidates).toHaveLength(20);
    expect(first?.candidates[0]).toEqual({
      id: '4D7u5KF7SP8',
      title: 'Get Lucky (feat. Pharrell Williams and Nile Rodgers)',
      artists: ['Daft Punk', 'Pharrell Williams'],
      durationS: 370,
      kind: 'song',
      variant: false,
      inLibrary: false,
      thumb: null,
    });
    // A video's artist is its channel.
    expect(first?.candidates.find((c) => c.kind === 'video')?.artists).toEqual(['Daft Punk']);
    // Thumbnails come from the image host through the net client; here every request fails.
    await waitFor(() => {
      expect(s.found).toHaveLength(2);
    });
    expect(new Set(s.requests.filter((u) => u.startsWith('https://i.ytimg.com/'))).size).toBe(20);
    expect(s.found[1]?.candidates.every((c) => c.thumb === null)).toBe(true);
    expect(readdirSync(join(s.userData, 'staging'))).toEqual([]);
  });

  it('answers a repeated query from the session cache, with "in library" asked again', async () => {
    const s = setup();
    await search('daft punk get lucky');
    await waitFor(() => {
      expect(s.found).toHaveLength(2);
    });
    s.sqlite
      .prepare(
        `INSERT INTO tracks (id, root_id, rel_path, size, mtime_ms, title, sort_key)
         VALUES (1, 1, 'a.mp3', 1, 1, 'a', 'a')`,
      )
      .run();
    s.sqlite
      .prepare(
        `INSERT INTO track_sources (track_id, kind, source_id, url, downloaded_at)
         VALUES (1, 'youtube', '4D7u5KF7SP8', 'u', 1)`,
      )
      .run();
    expect(await search('  Daft  Punk GET lucky ')).toEqual({ ok: true, value: {} });
    expect(runs(s.userData, 'search')).toHaveLength(1);
    expect(s.rows).toHaveLength(2);
    expect(s.found[2]?.query).toBe('Daft  Punk GET lucky');
    expect(s.found[2]?.candidates[0]).toMatchObject({ id: '4D7u5KF7SP8', inLibrary: true });
  });

  it('refuses offline and empty searches before anything runs', async () => {
    const s = setup();
    s.settings.set('network.offline', true);
    expect(await search('get lucky')).toMatchObject({ ok: false, error: { code: 'NET_OFFLINE' } });
    s.settings.set('network.offline', false);
    expect(await search('  ')).toMatchObject({ ok: false, error: { code: 'CMD_INVALID_ARGS' } });
    expect(await search('\u0000\u0001')).toMatchObject({
      ok: false,
      error: { code: 'FIND_EMPTY' },
    });
    expect([runs(s.userData, 'search'), s.rows, s.found]).toEqual([[], [], []]);
  });

  it('a bot check pauses YouTube: the next search fails at once, running nothing', async () => {
    const s = setup();
    expect(await search('nusic-botcheck')).toMatchObject({
      ok: false,
      error: { code: 'YT_BOT_CHECK' },
    });
    expect(await search('daft punk get lucky')).toMatchObject({
      ok: false,
      error: { code: 'RATE_LIMITED' },
    });
    expect(runs(s.userData, 'search')).toHaveLength(1);
    expect(s.found).toEqual([]);
  });

  it('a 429 on one query pauses YouTube even though the other answered', async () => {
    const s = setup();
    expect(await search('nusic-partial')).toMatchObject({
      ok: false,
      error: { code: 'RATE_LIMITED' },
    });
    expect(await search('daft punk get lucky')).toMatchObject({
      ok: false,
      error: { code: 'RATE_LIMITED' },
    });
    expect(runs(s.userData, 'search')).toHaveLength(1);
    expect(s.found).toEqual([]);
  });

  it('previews only a video a search offered: 15 seconds, its own codec, no thumbnail', async () => {
    const s = setup({ deno: true });
    expect(await preview('4D7u5KF7SP8')).toMatchObject({
      ok: false,
      error: { code: 'FIND_UNKNOWN' },
    });
    await search('daft punk get lucky');
    s.rows.length = 0;
    expect(await preview('4D7u5KF7SP8')).toEqual({ ok: true, value: {} });
    const [dl, ...more] = runs(s.userData, 'download');
    expect(more).toEqual([]);
    expect(dl).toContain('--download-sections *30-45');
    expect(dl).toContain('-- https://www.youtube.com/watch?v=4D7u5KF7SP8');
    expect(dl).not.toContain('--write-thumbnail');
    expect(dl).not.toContain('--audio-format');
    expect(s.rows.map((r) => r.host)).toEqual(['www.youtube.com']);
    // The playing clip stops first, then the new one plays from the session's clip cache.
    expect(s.clips).toHaveLength(2);
    expect(s.clips[0]).toBeNull();
    const url = s.clips[1] ?? '';
    expect(url).toMatch(/^nusic-media:\/\/preview\/[0-9a-f]{32}$/u);
    const target = s.service.clip(url.split('/').at(-1) ?? '');
    expect(target?.root).toBe(join(s.userData, 'cache', 'previews'));
    expect(existsSync(target?.path ?? '')).toBe(true);
    // Again: the same clip, no second run.
    expect(await preview('4D7u5KF7SP8')).toEqual({ ok: true, value: {} });
    expect([runs(s.userData, 'download').length, s.clips.at(-1)]).toEqual([1, url]);
    expect(await dispatch('find.stopPreview', {}, 'menu')).toEqual({ ok: true, value: {} });
    expect(s.clips.at(-1)).toBeNull();
    expect(s.service.clip('0'.repeat(32))).toBeNull();
  });

  it('a preview asks the legal notice first, once for two presses; declined, nothing runs', async () => {
    const s = setup({ deno: true, accept: false });
    await search('daft punk get lucky');
    const both = await Promise.all([preview('4D7u5KF7SP8'), preview('5NV6Rdv1a3I')]);
    expect(both.map((r) => r.ok)).toEqual([true, true]);
    expect(s.asked).toEqual(['Before you download']);
    expect(runs(s.userData, 'download')).toEqual([]);
  });

  it('a preview is refused offline, running nothing', async () => {
    const s = setup({ deno: true });
    await search('daft punk get lucky');
    s.settings.set('network.offline', true);
    expect(await preview('4D7u5KF7SP8')).toMatchObject({
      ok: false,
      error: { code: 'NET_OFFLINE' },
    });
    expect(runs(s.userData, 'download')).toEqual([]);
  });
});
