// Downloads (phase-2 §2.2–2.3): the checks before a link joins the queue, the persisted queue
// (jobs.ts) that the scheduler (scheduler.ts) starts under the rate budget (budget.ts), and each
// job's pipeline: resolve → guards → download → cover and tags (§2.4) → file by the naming
// template → index. Nothing touches the library before the filing step's atomic move. Each run gets a fresh staging folder, removed whatever
// happens; a job caught by a quit or a crash restarts at the next launch (JobStore.recover).
// Electron specifics (native dialogs, IPC events, navigation) are injected by src/main/index.ts.
import { mkdir, readdir, readFile, rm, stat, statfs } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import type Database from 'better-sqlite3';
import {
  canCancel,
  canRetry,
  LOG_KEPT,
  WORK_STAGES,
  type DownloadJob,
  type QueueState,
} from '../../shared/downloads';
import { COVER_MAX_BYTES, imageMime, type ArtResult } from '../../shared/covers';
import { t } from '../../shared/i18n';
import { DEFAULT_ALBUM_TEMPLATE, parseTemplate, renderTemplate } from '../../shared/naming';
import type { EventPayload } from '../../shared/ipc/contract';
import { err, ok, type AppError, type Result } from '../../shared/result';
import type { SettingId, SettingValue } from '../../shared/settings';
import { TOOL_NAMES } from '../../shared/tools';
import { onMainCommand } from '../commands/dispatcher';
import type { Library } from '../library/service';
import { normalize } from '../library/text';
import type { NetLogRow } from '../net/client';
import { screenImportUrl, screenUrl, type Lookup } from '../net/screen';
import { sourceOf } from '../net/services';
import { formatOf } from '../tags/ffmpeg-tag-writer';
import type { Picture, Tags, TagWriter } from '../tags/tag-writer';
import type { ToolBinary } from '../tools/discover';
import { toolEnv } from '../tools/env';
import type { ToolManager } from '../tools/manager';
import { logger, redact } from '../util/logger';
import { bucketOf, burstOf, HOUR, RateBudget, SPACING } from './budget';
import { fileInto } from './filing';
import { forUi, JobStore, type JobPatch, type JobRecord } from './jobs';
import { trackInfo, type TrackInfo } from './metadata';
import { downloadUrl, resolveUrl, TIMEOUTS, type Timeouts } from './runner';
import { Scheduler, type JobContext } from './scheduler';
import {
  downloadArgs,
  isLive,
  isPlaylist,
  MAX_FILESIZE,
  resolveArgs,
  type Done,
  type Resolved,
} from './ytdlp';

const log = logger('downloads');

export interface DownloadsDeps {
  userData: string;
  /** Settles once the tool manager has looked for every binary at startup. */
  toolsReady: Promise<void>;
  sqlite: Database.Database;
  tools: Pick<ToolManager, 'resolve' | 'status'>;
  library: Pick<Library, 'managedRoot' | 'index'>;
  settings: {
    get<Id extends SettingId>(id: Id): SettingValue<Id>;
    set(id: SettingId, value: unknown): Promise<Result<unknown>>;
  };
  /** Writes a download's tags in staging (ADR-120). */
  tagWriter: TagWriter;
  /** The tasks window crops a thumbnail to a square JPEG; main never decodes it (§2.4 step 4). */
  squareArt: (bytes: Uint8Array) => Promise<ArtResult>;
  /** Network Activity: one row per yt-dlp run, which the HTTP client never sees. */
  record: (row: NetLogRow) => void;
  /** A native dialog (security.md §7); true when the user chose `yes`. */
  ask: (o: { message: string; detail: string; yes: string }) => Promise<boolean>;
  notify: (n: EventPayload<'app.notice'>) => void;
  /** Jobs that changed: a new state, or progress. */
  publish: (jobs: DownloadJob[]) => void;
  /** The queue's pause, offline state or pacing changed. */
  publishQueue: (queue: QueueState) => void;
  /** Opens a view in the UI (Download tools, Library folders). */
  nav: (view: string) => void;
  /**
   * Links that arrived from outside (deep link, command line). A theme can restyle the import
   * sheet, so downloading one of these first asks in a native dialog (security.md §7).
   */
  outside: Set<string>;
  lookup?: Lookup;
  timeouts?: Timeouts;
  /** Test builds only: the spacing between job starts against one site (ADR-114). */
  spacing?: { minMs: number; maxMs: number };
}

export interface Downloads {
  list(): { jobs: DownloadJob[]; queue: QueueState };
  log(id: string): string[];
  /** A setting changed: pause, offline mode, pacing or concurrency. */
  settingChanged(id: string): void;
  /** At quit: running jobs are killed with their process trees and resume at the next launch. */
  stop(): void;
}

interface Tools {
  ytdlp: string;
  ffmpeg: string;
  version: string | null;
  deno: string | null;
}

/** Why a running job was stopped. */
const CANCEL = 'cancel';
const INTERRUPT = 'interrupt'; // paused, or offline mode turned on: back to the queue
const QUIT = 'quit'; // left as it is; JobStore.recover requeues it at the next launch

/** The site asked to slow down: its bucket backs off and the job waits in its place (ADR-112). */
const SLOW_DOWN = new Set(['YT_BOT_CHECK', 'RATE_LIMITED']);
/** Failures that are retried by themselves, MAX_ATTEMPTS tries in all, with backoff (ADR-112). */
const TRANSIENT = new Set(['TIMEOUT', 'OFFLINE']);
const MAX_ATTEMPTS = 3;
const RETRY_STEP_MS = 30_000;
/** Longer than this needs confirming (phase-2 §2.3). */
const MAX_DURATION_S = 4 * 3600;
/** A typical song's download and conversion, for the ETA. */
const TYPICAL_JOB_S = 30;
/** When the size is unknown, audio at 320 kbps (ADR-113). */
const BYTES_PER_S = 40_000;
const MB = 1024 * 1024;

const fail = (code: string, messageKey: string): AppError => ({ code, messageKey });
const CANCELED = fail('CANCELED', 'error.download.canceled');
const errno = (e: unknown): string | undefined => (e as NodeJS.ErrnoException | null)?.code;
const youtube = (source: string): boolean => bucketOf(source) === 'youtube';

/** What yt-dlp may leave in staging: the audio in each format it extracts to, and a thumbnail. */
const AUDIO = new Set(['.mp3', '.m4a', '.opus', '.ogg', '.flac', '.wav']);
const IMAGE = new Set(['.jpg', '.jpeg', '.png', '.webp']);

/**
 * The one audio file and the thumbnail yt-dlp left in staging. Its own printed paths are never
 * used (phase-2 §2.4 step 1); the tag writer checks the audio's first bytes before ffmpeg reads
 * it, and the tasks window the thumbnail's.
 */
async function staged(staging: string): Promise<{ audio: string | null; thumb: string | null }> {
  const files = (await readdir(staging, { withFileTypes: true })).filter((e) => e.isFile());
  const of = (exts: Set<string>): string[] =>
    files.filter((e) => exts.has(extname(e.name).toLowerCase())).map((e) => join(staging, e.name));
  const audio = of(AUDIO);
  return { audio: audio.length === 1 ? (audio[0] ?? null) : null, thumb: of(IMAGE)[0] ?? null };
}

/** Folders and a file stem from the naming templates (naming.md §1). */
function pathFor(info: TrackInfo, template: string): { dirs: string[]; stem: string } {
  const t = parseTemplate(template) ?? parseTemplate(DEFAULT_ALBUM_TEMPLATE);
  if (!t) throw new Error('the default naming template does not parse');
  return renderTemplate(t, {
    artist: info.artists[0] ?? null,
    artists: info.artists.join(', '),
    albumartist: info.albumArtists.join(', '),
    album: info.album,
    title: info.title,
    track: info.track,
    disc: info.disc,
    year: info.year,
    genre: info.genres[0] ?? null,
  });
}

export function createDownloads(deps: DownloadsDeps): Downloads {
  const { settings, userData, sqlite } = deps;
  const stagingRoot = join(userData, 'staging');
  const timeouts = deps.timeouts ?? TIMEOUTS;
  const spacing = deps.spacing ?? SPACING;
  const store = new JobStore(sqlite);
  store.recover();
  // Staging is cleaned at launch (security.md §8); recovered jobs start with fresh folders.
  const cleaned = rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
  const budget = new RateBudget({ hourly: () => settings.get('downloads.hourlyLimit'), spacing });
  /** Running jobs with their in-memory progress, which is not written to the database. */
  const live = new Map<string, JobRecord>();
  const q = {
    excluded: sqlite.prepare('SELECT 1 FROM excluded_sources WHERE kind = ? AND source_id = ?'),
    known: sqlite.prepare('SELECT track_id FROM track_sources WHERE kind = ? AND source_id = ?'),
    near: sqlite.prepare(`SELECT t.id, t.title, a.name FROM tracks t
      JOIN track_artists ta ON ta.track_id = t.id AND ta.role = 'primary'
      JOIN artists a ON a.id = ta.artist_id
      WHERE t.missing_since IS NULL AND t.duration_ms BETWEEN ? AND ?`),
    pending: sqlite.prepare(
      `SELECT 1 FROM download_jobs WHERE url = ? AND status IN (${['queued', ...WORK_STAGES]
        .map((x) => `'${x}'`)
        .join(', ')})`,
    ),
    source: sqlite.prepare(`INSERT OR IGNORE INTO track_sources
      (track_id, kind, source_id, url, tool_version, downloaded_at) VALUES (?, ?, ?, ?, ?, ?)`),
  };

  // Quitting must not refill the budget: replay the last hour of yt-dlp runs (ADR-111).
  const runs = sqlite
    .prepare(`SELECT at, host FROM net_log WHERE purpose = 'yt-dlp' AND at > ? ORDER BY at`)
    .all(Date.now() - HOUR) as { at: number; host: string }[];
  const perBucket = new Map<string, number[]>();
  for (const r of runs) {
    const b = bucketOf(sourceOf(r.host));
    perBucket.set(b, [...(perBucket.get(b) ?? []), r.at]);
  }
  for (const [b, times] of perBucket) budget.replay(b, times);

  // Set at quit. The database closes in the same `will-quit`, and an aborted job settles after
  // it: from here on nothing is written or published (an unhandled error would block the quit).
  let stopped = false;
  const scheduler = new Scheduler({
    budget,
    queued: () => store.queued(),
    run,
    concurrency: () => settings.get('downloads.concurrency'),
    blocked: () => settings.get('downloads.paused') || settings.get('network.offline'),
    settled: () => {
      if (!stopped) deps.publishQueue(queueState());
    },
  });

  function queueState(): QueueState {
    const hourly = settings.get('downloads.hourlyLimit');
    const now = Date.now();
    const queued = new Map<string, number>();
    /** The last retry delay to run out, per site. */
    const retryAt = new Map<string, number>();
    for (const j of store.queued()) {
      const b = bucketOf(j.source);
      queued.set(b, (queued.get(b) ?? 0) + 1);
      retryAt.set(b, Math.max(retryAt.get(b) ?? 0, j.nextAttemptAt));
    }
    const buckets = new Set([
      ...queued.keys(),
      ...[...live.values()].map((j) => bucketOf(j.source)),
    ]);
    const perS = (hourly - burstOf(hourly)) / 3600;
    return {
      paused: settings.get('downloads.paused'),
      offline: settings.get('network.offline'),
      hourly,
      sources: [...buckets].slice(0, 20).map((bucket) => {
        const waiting = queued.get(bucket) ?? 0;
        const running = scheduler.runningIn(bucket);
        const resumeAt = budget.resumeAt(bucket);
        // Honest: the slowest of the budget, the spacing and the work itself, after any pause.
        // A queued song needs two yt-dlp runs; a running one about one more.
        const budgetS = Math.max(0, 2 * waiting + running - budget.tokens(bucket)) / perS;
        const spacingS = (waiting * (spacing.minMs + spacing.maxMs)) / 2000;
        const workS = ((waiting + running) * TYPICAL_JOB_S) / settings.get('downloads.concurrency');
        const pausedS = resumeAt === null ? 0 : (resumeAt - now) / 1000;
        const retryS = ((retryAt.get(bucket) ?? 0) - now) / 1000 + TYPICAL_JOB_S;
        return {
          bucket,
          queued: waiting,
          running,
          etaS: Math.round(Math.max(pausedS + Math.max(budgetS, spacingS, workS), retryS)),
          resumeAt,
        };
      }),
    };
  }

  /** Publishes changed jobs and the queue they changed. */
  const emit = (jobs: (JobRecord | undefined)[]): void => {
    if (stopped) return;
    const changed = jobs.filter((j): j is JobRecord => j !== undefined);
    if (changed.length > 0) deps.publish(changed.map(forUi));
    deps.publishQueue(queueState());
  };

  /** Each binary the download needs, verified. With `guide`, a missing one opens Download tools. */
  async function findTools(forYoutube: boolean, guide: boolean): Promise<Result<Tools>> {
    const need: ToolBinary[] = [
      'yt-dlp',
      'ffmpeg',
      'ffprobe',
      ...(forYoutube ? ['deno' as const] : []),
    ];
    await deps.toolsReady;
    const found = new Map<ToolBinary, string>();
    const toTools = (binary: ToolBinary, missing: boolean): void => {
      if (!guide) return;
      deps.notify({
        level: 'info',
        messageKey: missing ? 'notice.download.needsTool' : 'notice.download.toolProblem',
        params: { name: TOOL_NAMES[binary] },
      });
      deps.nav('tools');
    };
    for (const binary of need) {
      const r = await deps.tools.resolve(binary);
      if (!r.ok) {
        const missing = r.error.code === 'TOOL_NOT_INSTALLED';
        toTools(binary, missing);
        return missing ? err('TOOL_MISSING', 'error.download.toolMissing', TOOL_NAMES[binary]) : r;
      }
      found.set(binary, r.value);
    }
    // yt-dlp is given one ffmpeg folder and looks for ffprobe there too.
    const [ffmpeg = '', ffprobe = ''] = [found.get('ffmpeg'), found.get('ffprobe')];
    if (dirname(ffmpeg) !== dirname(ffprobe)) {
      toTools('ffprobe', false);
      return err('TOOLS_APART', 'error.download.toolsApart');
    }
    const status = await deps.tools.status();
    const version =
      status.tools.flatMap((x) => x.binaries).find((b) => b.binary === 'yt-dlp')?.found?.version ??
      null;
    return ok({
      ytdlp: found.get('yt-dlp') ?? '',
      ffmpeg,
      version,
      deno: found.get('deno') ?? null,
    });
  }

  /** The checks before a link joins the queue. Declining the notice is not an error. */
  async function start(raw: string): Promise<Result<void>> {
    const allowLocal = settings.get('network.allowLocalSources');
    const screened = screenUrl(raw, allowLocal);
    if (!screened.ok) return screened;
    const { source } = screened.value;
    // "Other (experimental)" sites need a per-URL confirmation, which arrives with 2.5 (ADR-105).
    if (source === 'other') return err('IMPORT_URL_UNSUPPORTED', 'error.importUrl.unsupported');
    if (settings.get('network.offline')) return err('NET_OFFLINE', 'error.net.offline');
    if (deps.outside.has(raw)) {
      const sure = await deps.ask({
        message: t('download.outside.title'),
        detail: t('download.outside.detail', { url: screened.value.href }),
        yes: t('download.outside.yes'),
      });
      if (!sure) return ok(undefined);
      deps.outside.delete(raw);
    }
    if (!settings.get('downloads.noticeAccepted')) {
      const agreed = await deps.ask({
        message: t('download.notice.title'),
        detail: t('download.notice.detail'),
        yes: t('download.notice.agree'),
      });
      if (!agreed) return ok(undefined);
      await settings.set('downloads.noticeAccepted', true);
    }
    const tools = await findTools(youtube(source), true);
    if (!tools.ok) return tools;
    if (!deps.library.managedRoot()) {
      deps.nav('folders');
      return err('NO_MANAGED_FOLDER', 'error.download.noManagedFolder');
    }
    // Resolving the name is the first network I/O, after every confirmation (security.md §4).
    const checked = await screenImportUrl(raw, {
      allowLocal,
      offline: settings.get('network.offline'),
      ...(deps.lookup ? { lookup: deps.lookup } : {}),
    });
    if (!checked.ok) return checked;
    // The same link twice at once would download twice: the duplicate guard looks at the library.
    if (q.pending.get(checked.value.href)) return err('DOWNLOAD_PENDING', 'error.download.pending');
    // The format is fixed now: changing the setting later doesn't change queued jobs (ADR-121).
    emit(
      store.add([
        {
          url: checked.value.href,
          source,
          format: settings.get('downloads.format'),
          mp3Quality: settings.get('downloads.mp3Quality'),
        },
      ]),
    );
    scheduler.pump();
    return ok(undefined);
  }

  /** Free bytes above the floor on the fullest of these disks. */
  async function room(dirs: string[]): Promise<number> {
    const floor = settings.get('downloads.diskFloorMb') * MB;
    let least = Infinity;
    for (const dir of dirs) {
      const s = await statfs(dir);
      least = Math.min(least, s.bavail * s.bsize - floor);
    }
    return least;
  }

  /** A song already in the library with the same title and primary artist, ±3 s (phase-2 §2.3). */
  function lookalike(meta: TrackInfo, durationS: number): number | null {
    const title = normalize(meta.title);
    const artist = normalize(meta.artists[0] ?? '');
    if (!title || !artist) return null;
    const ms = durationS * 1000;
    const rows = q.near.all(ms - 3000, ms + 3000) as {
      id: number;
      title: string | null;
      name: string;
    }[];
    return (
      rows.find((r) => normalize(r.title ?? '') === title && normalize(r.name) === artist)?.id ??
      null
    );
  }

  /** The guards before download (phase-2 §2.3): what to do instead, or null to go ahead. */
  function guard(
    job: JobRecord,
    r: Resolved,
    meta: TrackInfo,
  ): {
    status: 'skipped_duplicate' | 'needs_review';
    error: AppError;
    trackId: number | null;
  } | null {
    // "Download anyway" answered every question below.
    if (job.confirmed) return null;
    const kind = bucketOf(job.source); // YouTube Music items are YouTube videos: one ID space
    if (q.excluded.get(kind, r.id))
      return {
        status: 'skipped_duplicate',
        error: fail('EXCLUDED', 'error.download.excluded'),
        trackId: null,
      };
    const known = q.known.get(kind, r.id) as { track_id: number } | undefined;
    if (known)
      return {
        status: 'skipped_duplicate',
        error: fail('DUPLICATE', 'error.download.duplicate'),
        trackId: known.track_id,
      };
    if ((r.duration ?? 0) > MAX_DURATION_S)
      return {
        status: 'needs_review',
        error: fail('LONG_ITEM', 'error.download.long'),
        trackId: null,
      };
    if ((r.filesize ?? 0) > MAX_FILESIZE)
      return {
        status: 'needs_review',
        error: fail('LARGE_ITEM', 'error.download.large'),
        trackId: null,
      };
    const choice = settings.get('downloads.lookalikes');
    const like = choice === 'download' || r.duration == null ? null : lookalike(meta, r.duration);
    if (like !== null)
      return {
        status: choice === 'skip' ? 'skipped_duplicate' : 'needs_review',
        error: fail('LOOKALIKE', 'error.download.lookalike'),
        trackId: like,
      };
    return null;
  }

  /**
   * The cover from the thumbnail yt-dlp wrote, squared by the tasks window (§2.4 step 4). Any
   * failure means no cover, never a failed download.
   */
  async function coverFrom(thumb: string | null): Promise<Picture | null> {
    if (!thumb) return null;
    try {
      if ((await stat(thumb)).size > COVER_MAX_BYTES) return null;
      const bytes = await readFile(thumb);
      if (!imageMime(bytes)) return null;
      const r = await deps.squareArt(bytes);
      if (r.ok) return { data: r.bytes, mime: 'image/jpeg', width: r.side, height: r.side };
      log.info('a download has no cover:', r.reason);
    } catch (e) {
      log.warn('a download has no cover; the tasks window is unavailable', e);
    }
    return null;
  }

  /** What the file's tags say (§2.4 step 6). */
  const tagsFor = (info: TrackInfo, done: Done, url: string, cover: Picture | null): Tags => ({
    title: info.title,
    artists: info.artists,
    album: info.album,
    albumArtists: info.albumArtists,
    track: info.track ? { no: info.track, total: null } : null,
    disc: info.disc ? { no: info.disc, total: null } : null,
    year: info.year,
    genres: info.genres,
    cover,
    custom: settings.get('tags.writeSource') ? { NUSIC_SOURCE: done.webpage_url ?? url } : {},
  });

  /** One job, start to end. The scheduler has taken care of spacing; tokens come per run. */
  async function run(id: string, { signal, acquire }: JobContext): Promise<void> {
    const queued = store.get(id);
    if (queued?.status !== 'queued') return;
    let job: JobRecord = queued;
    /** A state change: written, then published with the queue. */
    const save = (patch: JobPatch): void => {
      if (stopped) return;
      job = store.set(id, patch) ?? { ...job, ...patch };
      live.set(id, job);
      emit([job]);
    };
    /** Progress: published only. */
    const show = (patch: JobPatch): void => {
      job = { ...job, ...patch };
      live.set(id, job);
      deps.publish([forUi(job)]);
    };
    const bucket = bucketOf(job.source);
    const url = job.url;
    const lines: string[] = [];
    const keep = (line: string): void => {
      lines.push(redact(line).slice(0, 500));
      if (lines.length > LOG_KEPT) lines.shift();
    };
    // yt-dlp's own requests bypass the HTTP client: each run is one row with its site's host,
    // and one token from the site's budget.
    const host = new URL(url).hostname;
    const nextRun = async (): Promise<void> => {
      await acquire();
      signal.throwIfAborted();
      deps.record({
        at: Date.now(),
        host,
        purpose: 'yt-dlp',
        bytesOut: 0,
        bytesIn: 0,
        status: null,
      });
    };
    const staging = join(stagingRoot, id);
    const tmp = join(staging, '.tmp');
    let filed = false;
    const idle = { progress: null, speedBps: null, etaS: null };

    /** Where a failure leaves the job: back in the queue, or ended with `patch`'s state. */
    const end = (e: AppError, patch: JobPatch = {}): void => {
      const reason: unknown = signal.aborted && !filed ? signal.reason : null;
      if (stopped || reason === QUIT) return;
      if (reason === INTERRUPT) {
        emit([store.requeue(id, { keep: true })]);
        return;
      }
      if (reason === CANCEL || e.code === 'CANCELED') {
        save({ ...idle, status: 'canceled', error: null });
        return;
      }
      if (SLOW_DOWN.has(e.code) && !filed) {
        const until = budget.backoff(bucket);
        log.warn('a site asked to slow down; pausing it until', new Date(until).toISOString());
        emit([store.requeue(id, { keep: true, patch: { error: e } })]);
        // The site's other jobs wait in their places too, rather than hold a slot until then.
        interrupt(bucket);
        return;
      }
      if (TRANSIENT.has(e.code) && !filed && job.attempts + 1 < MAX_ATTEMPTS) {
        const step = RETRY_STEP_MS * 2 ** job.attempts;
        const wait = step / 2 + (Math.random() * step) / 2;
        emit([
          store.requeue(id, {
            keep: true,
            patch: {
              error: e,
              attempts: job.attempts + 1,
              nextAttemptAt: Math.round(Date.now() + wait),
            },
          }),
        ]);
        return;
      }
      if (e.code === 'DISK_FULL') {
        deps.notify({ level: 'error', messageKey: 'notice.download.diskFull' });
        void settings.set('downloads.paused', true);
      }
      save({ ...idle, status: 'failed', ...patch, error: e, attempts: job.attempts + 1 });
      if (patch.status === undefined) log.warn('download failed', e.code);
    };

    try {
      save({ ...idle, status: 'resolving', stage: 'resolving' });
      await cleaned;
      await rm(staging, { recursive: true, force: true });
      await mkdir(tmp, { recursive: true });
      const tools = await findTools(youtube(job.source), false);
      if (!tools.ok) {
        end(tools.error);
        return;
      }
      const root = deps.library.managedRoot();
      if (!root) {
        end(fail('NO_MANAGED_FOLDER', 'error.download.noManagedFolder'));
        return;
      }
      const ctx = {
        cwd: staging,
        env: toolEnv({ userData, tmpDir: tmp, toolDirs: [] }),
        signal,
        onLog: keep,
      };
      const o = {
        deno: tools.value.deno,
        cacheDir: join(userData, 'cache', 'yt-dlp'),
        ffmpegDir: dirname(tools.value.ffmpeg),
        staging,
        tmp,
      };

      await nextRun();
      const resolved = await resolveUrl(tools.value.ytdlp, resolveArgs(o, url), ctx, timeouts);
      if (!resolved.ok) {
        end(resolved.error);
        return;
      }
      if (isPlaylist(resolved.value)) {
        end(fail('PLAYLIST', 'error.download.playlist'));
        return;
      }
      if (isLive(resolved.value)) {
        end(fail('LIVE', 'error.download.live'));
        return;
      }
      const meta = trackInfo(resolved.value);
      const named = { title: meta.title || null, artist: meta.artists.join(', ') || null };
      const asked = guard(job, resolved.value, meta);
      if (asked) {
        end(asked.error, { ...named, status: asked.status, trackId: asked.trackId });
        return;
      }
      const free = await room([stagingRoot, root.path]);
      // The download and its conversion sit in staging together.
      const size = resolved.value.filesize ?? (resolved.value.duration ?? 0) * BYTES_PER_S;
      if (free < 2 * size) {
        end(fail('DISK_FULL', 'error.download.diskFull'), named);
        return;
      }
      save({ ...named, status: 'downloading', stage: 'downloading' });

      await nextRun();
      const args = downloadArgs(
        // A larger item the user confirmed may take what the disk can spare (ADR-113).
        {
          ...o,
          format: job.format,
          mp3Quality: job.mp3Quality,
          ...(job.confirmed ? { maxFilesize: Math.max(MAX_FILESIZE, Math.floor(free / 2)) } : {}),
        },
        url,
      );
      const done = await downloadUrl(
        tools.value.ytdlp,
        args,
        {
          ...ctx,
          durationS: resolved.value.duration ?? null,
          onStage: (stage, p) => {
            if (stage === 'downloading')
              show({
                progress: p?.fraction ?? null,
                speedBps: p?.speed ?? null,
                etaS: p?.eta ?? null,
              });
            else if (job.status !== 'postprocessing')
              save({ ...idle, status: 'postprocessing', stage: 'postprocessing' });
          },
        },
        timeouts,
      );
      if (!done.ok) {
        end(done.error);
        return;
      }
      budget.succeeded(bucket);

      save({ ...idle, status: 'tagging', stage: 'tagging' });
      const files = await staged(staging);
      const audio = files.audio;
      if (!audio) {
        end(fail('NOTHING_DOWNLOADED', 'error.download.nothing'));
        return;
      }
      const info = trackInfo(done.value);
      // Loudness analysis (§2.4 step 5) is 4.2's analyzer, which takes every track with no
      // measured loudness, newest first (ADR-124). Nothing to queue before it exists.
      if (formatOf(audio)) {
        const cover = await coverFrom(files.thumb);
        const media = (resolved.value.duration ?? done.value.duration ?? 3600) * 1000;
        const tag = await deps.tagWriter.write(audio, tagsFor(info, done.value, url, cover), {
          within: staging,
          id3v2Version: settings.get('tags.id3v2Version'),
          signal,
          // Like a post-processor (ytdlp-runner.md §3): a large file takes a while to copy.
          timeoutMs: Math.max(timeouts.ppMinMs, 1.5 * media),
          onLog: keep,
        });
        if (!tag.ok) {
          end(tag.error);
          return;
        }
      } else log.warn('a download in a format with no tag writer is filed untagged');
      if (signal.aborted) {
        end(CANCELED);
        return;
      }

      // From here on the file goes into the library; a cancel no longer applies.
      const artist = info.artists.join(', ');
      save({ status: 'filing', stage: 'filing', title: info.title, artist: artist || null });
      const where = pathFor(
        info,
        settings.get(info.album ? 'library.namingTemplate' : 'library.singlesTemplate'),
      );
      const ext = extname(audio).slice(1).toLowerCase();
      const into = await fileInto(root.path, where.dirs, where.stem, ext, audio);
      if (!into.ok) {
        end(into.error);
        return;
      }
      filed = true;

      save({ status: 'indexing', stage: 'indexing' });
      const trackId = await deps.library.index(root.id, into.value.rel);
      if (trackId === null) {
        end(fail('INDEX_FAILED', 'error.download.index'));
        return;
      }
      q.source.run(
        trackId,
        bucketOf(job.source),
        done.value.id,
        done.value.webpage_url ?? url,
        tools.value.version,
        Date.now(),
      );
      save({ status: 'done', trackId, error: null });
      log.info('downloaded and filed a track', job.source);
    } catch (e) {
      // An abort while waiting for a token rejects with its reason.
      if (signal.aborted && !filed) {
        end(CANCELED);
        return;
      }
      log.error('download failed', e);
      // Once filed, the file is in the library whatever failed next: say so.
      end(
        filed
          ? fail('INDEX_FAILED', 'error.download.index')
          : errno(e) === 'ENOSPC'
            ? fail('DISK_FULL', 'error.download.diskFull')
            : fail('INTERNAL', 'error.internal'),
      );
    } finally {
      live.delete(id);
      if (!stopped) store.setLog(id, lines);
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Jobs still contacting a site (`bucket`, or any) go back to their places in the queue. */
  const interrupt = (bucket?: string): void => {
    for (const j of live.values())
      if (
        (j.status === 'resolving' || j.status === 'downloading') &&
        (bucket === undefined || bucketOf(j.source) === bucket)
      )
        scheduler.abort(j.id, INTERRUPT);
  };

  // One start at a time: the confirmations are dialogs, and the notice is asked once.
  let starting: Promise<unknown> = Promise.resolve();
  onMainCommand('downloads.start', ({ url }) => {
    const next = starting.then(() => start(url));
    starting = next.catch(() => undefined);
    return next;
  });
  onMainCommand('downloads.cancel', ({ id }) => {
    const job = live.get(id) ?? store.get(id);
    if (!job || !canCancel(job.status))
      return err('DOWNLOAD_NOT_CANCELABLE', 'error.download.notCancelable');
    if (!scheduler.abort(id, CANCEL)) emit([store.set(id, { status: 'canceled', error: null })]);
    return ok(undefined);
  });
  onMainCommand('downloads.retry', ({ id }) => {
    const job = store.get(id);
    if (!job || !canRetry(job.status) || scheduler.has(id))
      return err('DOWNLOAD_NOT_RETRYABLE', 'error.download.notRetryable');
    // Retrying one that asked (a duplicate, a long or large item) is the answer "Download anyway".
    const answered = job.status === 'needs_review' || job.status === 'skipped_duplicate';
    emit([
      store.requeue(id, {
        keep: false,
        patch: {
          attempts: 0,
          nextAttemptAt: 0,
          error: null,
          stage: null,
          confirmed: job.confirmed || answered,
        },
      }),
    ]);
    scheduler.pump();
    return ok(undefined);
  });
  onMainCommand('downloads.retryFailed', () => {
    emit(store.retryFailed());
    scheduler.pump();
  });
  onMainCommand('downloads.pause', () => settings.set('downloads.paused', true));
  onMainCommand('downloads.resume', () => settings.set('downloads.paused', false));
  onMainCommand('downloads.move', ({ id, before }) => {
    const moved = store.move(id, before);
    if (!moved) return err('DOWNLOAD_NOT_MOVABLE', 'error.download.notMovable');
    emit([moved]);
    scheduler.pump();
    return ok(undefined);
  });

  scheduler.pump();

  return {
    list: () => ({
      jobs: store.all().map((j) => forUi(live.get(j.id) ?? j)),
      queue: queueState(),
    }),
    log: (id) => store.log(id),
    settingChanged(id) {
      if (stopped) return;
      if (id === 'downloads.paused' || id === 'network.offline') {
        if (settings.get('downloads.paused') || settings.get('network.offline')) interrupt();
      }
      if (id.startsWith('downloads.') || id === 'network.offline') {
        scheduler.pump();
        deps.publishQueue(queueState());
      }
    },
    stop() {
      stopped = true;
      scheduler.stop(QUIT);
    },
  };
}
