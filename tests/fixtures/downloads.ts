// The downloads service as the tests drive it (ADR-100): the fake yt-dlp, the real ffmpeg when
// there is one, the tagger in-process, a real database and the real command dispatcher, with
// everything it reports recorded. Used by the service's own tests and by 3.2's import tests.
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { dispatch } from '../../src/main/commands/dispatcher';
import { openDatabase } from '../../src/main/db/database';
import { createDownloads, type Downloads } from '../../src/main/downloads/service';
import { createNetClient, type NetLogRow, type Transport } from '../../src/main/net/client';
import { createTaglibTagWriter } from '../../src/main/tags/taglib-tag-writer';
import type { ToolBinary } from '../../src/main/tools/discover';
import type { DownloadJob, JobStatus, QueueState } from '../../src/shared/downloads';
import type { FindResults } from '../../src/shared/find';
import type { ChosenOptions, Preview } from '../../src/shared/import';
import { err, ok } from '../../src/shared/result';
import { defaultSettings } from '../../src/shared/settings';
import type { ToolsStatus } from '../../src/shared/tools';
import { fakeTree, testFfmpegDir } from './fake-tools/install';
import { inProcessTagger } from './tagger';

export const ffmpegDir = testFfmpegDir();
const exe = (name: string): string => (process.platform === 'win32' ? `${name}.exe` : name);
export const TERMINAL: JobStatus[] = [
  'done',
  'failed',
  'canceled',
  'skipped_duplicate',
  'needs_review',
];
/**
 * vi.waitFor's 1 s default is too short where the fake yt-dlp starts slowly (Windows: a C#
 * launcher, then Node), so every wait here allows 20 s.
 */
export const waitFor = (fn: () => void): Promise<void> =>
  vi.waitFor(fn, { timeout: 20_000, interval: 50 });

export function setupDownloads(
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
    /** A YouTube video reached the library (3.2's import hook). */
    downloaded?: (sourceId: string, trackId: number) => void;
    /** Any download was filed with this source (5.4's manifest hook). */
    sourced?: (kind: string, sourceId: string, trackId: number) => void;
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
    migrationsDir: join(import.meta.dirname, '../../src/main/db/migrations'),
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
  const lists: { name: string; tracks: number[]; origin?: string }[] = [];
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
      create: (name, origin) =>
        lists.push({ name, tracks: [], ...(origin === undefined ? {} : { origin }) }) + 6,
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
    ...(o.downloaded ? { downloaded: o.downloaded } : {}),
    ...(o.sourced ? { sourced: o.sourced } : {}),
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
    // And the scheduler has let go of every job: a job's status ends before its cleanup does,
    // and until then Retry refuses and Cancel aborts it (slow on Windows).
    if (!until)
      await waitFor(() => {
        expect(queues.at(-1)?.sources.every((x) => x.running === 0) ?? true).toBe(true);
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
