// Downloads (phase-2 §2.2–2.5): looking a link up for the import sheet's preview, the checks
// before a link (or a playlist's chosen entries) joins the queue, the persisted queue (jobs.ts)
// that the scheduler (scheduler.ts) starts under the rate budget (budget.ts), and each job's
// pipeline: resolve → guards → download → split by chapters → MusicBrainz, cover and tags (§2.4)
// → file by the naming template → index → playlist. Nothing touches the library before the
// filing step's atomic move. Each run gets a fresh staging folder, removed whatever happens; a
// job caught by a quit or a crash restarts at the next launch (JobStore.recover).
// Electron specifics (native dialogs, IPC events, navigation) are injected by src/main/index.ts.
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, statfs } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import {
  canCancel,
  canRetry,
  LOG_KEPT,
  WORK_STAGES,
  type DownloadJob,
  type QueueState,
} from '../../shared/downloads';
import { SCHEME_MEDIA } from '../../shared/constants';
import { COVER_MAX_BYTES, imageMime, type ArtResult } from '../../shared/covers';
import { CANDIDATES_MAX, watchUrl, type Candidate, type FindResults } from '../../shared/find';
import { t } from '../../shared/i18n';
import { linkSite } from '../../shared/linked';
import {
  MAX_LINKS,
  siteOf,
  type ChosenOptions,
  type Preview,
  type PreviewEntry,
} from '../../shared/import';
import { pathFor, templateFor } from '../../shared/naming';
import { tagText } from '../../shared/sanitize';
import type { EventPayload } from '../../shared/ipc/contract';
import { err, ok, type AppError, type Result } from '../../shared/result';
import type { SettingId, SettingValue } from '../../shared/settings';
import { TOOL_NAMES } from '../../shared/tools';
import { onMainCommand } from '../commands/dispatcher';
import type { Root } from '../library/roots';
import type { Library } from '../library/service';
import { normalize } from '../library/text';
import type { NetClient, NetLogRow } from '../net/client';
import { screenImportUrl, screenUrl, type Lookup, type ScreenedUrl } from '../net/screen';
import { sourceOf, type Source } from '../net/services';
import type { MediaTarget } from '../security/media-protocol';
import { patchOf, taggable, type Tags, type TagWriter } from '../tags/tag-writer';
import type { ToolBinary } from '../tools/discover';
import { toolEnv } from '../tools/env';
import type { ToolManager } from '../tools/manager';
import { logger, redact } from '../util/logger';
import { isInside } from '../util/paths';
import { bucketOf, burstOf, HOUR, RateBudget, SPACING } from './budget';
import {
  cleanQuery,
  clipSection,
  findQueries,
  FoundSchema,
  pagesByQuery,
  rank,
  searchArgs,
  type Found,
} from './candidates';
import { fileInto } from './filing';
import {
  forUi,
  JobStore,
  ulid,
  type JobChoices,
  type JobLog,
  type JobPatch,
  type JobRecord,
} from './jobs';
import { trackInfo, type TrackInfo } from './metadata';
import { createMusicBrainz, type MusicBrainz } from './musicbrainz';
import { debugReport, type AppAbout } from './report';
import { downloadUrl, resolveUrl, searchUrls, TIMEOUTS, type Timeouts } from './runner';
import { Scheduler, type JobContext } from './scheduler';
import { createThumbs } from './thumbs';
import {
  downloadArgs,
  isLive,
  isPlaylist,
  MAX_FILESIZE,
  resolveArgs,
  SPONSORBLOCK_HOST,
  type Chapter,
  type Done,
  type Entry,
  type Resolved,
} from './ytdlp';

const log = logger('downloads');

export interface DownloadsDeps {
  userData: string;
  /** Settles once the tool manager has looked for every binary at startup. */
  toolsReady: Promise<void>;
  sqlite: Database.Database;
  tools: Pick<ToolManager, 'resolve' | 'status'>;
  library: {
    /** The managed folder with this ID, else the first; undefined when there is none. */
    managedRoot(id?: number | null): Root | undefined;
    index: Library['index'];
  };
  /** Thumbnails, MusicBrainz and the Cover Art Archive (security.md §4). */
  http: Pick<NetClient, 'json' | 'request'>;
  /** Where a finished import's tracks go when it names a playlist. */
  playlists: {
    exists(id: number): boolean;
    /**
     * A new playlist with this name (or "name 2"…); its ID. `origin`: the playlist link it came
     * from, which it can be linked to later (phase-3 §3.6).
     */
    create(name: string, origin?: string): number;
    append(id: number, trackIds: number[]): void;
  };
  settings: {
    get<Id extends SettingId>(id: Id): SettingValue<Id>;
    set(id: SettingId, value: unknown): Promise<Result<unknown>>;
  };
  /** Writes a download's tags in staging (ADR-127). */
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
  /** A link the import sheet asked about, resolved (and again with its thumbnail). */
  previewed: (p: Preview) => void;
  /** Find music's candidates for a query (and again with their thumbnails). */
  found: (r: FindResults) => void;
  /**
   * A YouTube video is in the library now: downloaded, or found there by the duplicate guard.
   * Import items matched to it get its track (3.2).
   */
  downloaded?: (sourceId: string, trackId: number) => void;
  /**
   * A download from any site was filed and indexed with this source (`track_sources` kind and
   * ID): a manifest rebuild's ghost rows waiting for it get its track (phase-5 §5.4).
   */
  sourced?: (kind: string, sourceId: string, trackId: number) => void;
  /** The preview deck plays this `nusic-media://preview/…` clip, or stops (null). */
  playClip: (url: string | null) => void;
  /** The queue's pause, offline state or pacing changed. */
  publishQueue: (queue: QueueState) => void;
  /** Opens a view in the UI (Download tools, Library folders). */
  nav: (view: string) => void;
  /**
   * Links that arrived from outside (deep link, command line). A theme can restyle the import
   * sheet, so downloading one of these first asks in a native dialog (security.md §7).
   */
  outside: Set<string>;
  /** The app's versions, for the debug report. */
  about: () => AppAbout;
  /** Puts the debug report on the clipboard (main's; the renderer never sees the text). */
  copy: (text: string) => Promise<void>;
  lookup?: Lookup;
  /** Shared with the tag editor's auto-tag, so the two keep one pace (services.md). */
  musicbrainz?: MusicBrainz;
  timeouts?: Timeouts;
  /** Test builds only: the spacing between job starts against one site (ADR-114). */
  spacing?: { minMs: number; maxMs: number };
}

/** One entry of a list read for a linked playlist: its source as `track_sources` keys it. */
export interface ListedEntry {
  kind: string;
  id: string;
  url: string;
  title: string;
  /** The uploader or channel, when the site says. */
  artist: string | null;
  durationS: number | null;
}

/** A playlist or a channel's uploads as a linked playlist's re-check reads it. */
export interface Listed {
  title: string;
  uploader: string | null;
  entries: ListedEntry[];
}

/** What a failed look-up left for its card's "Details" and debug report (ADR-148). */
interface Trace extends JobLog {
  code: string | null;
}

export interface Downloads {
  list(): { jobs: DownloadJob[]; queue: QueueState };
  /** A job's log lines, or a failed look-up's by its link: what "Details" shows, redacted. */
  log(of: { id: string } | { link: string }): string[];
  /** A setting changed: pause, offline mode, pacing or concurrency. */
  settingChanged(id: string): void;
  /** At quit: running jobs are killed with their process trees and resume at the next launch. */
  stop(): void;
  /**
   * Settles once launch's staging cleanup is done. Another service on the same folder (a test's
   * relaunch) waits for it, or the cleanup can remove a folder the new one just made.
   */
  ready: Promise<void>;
  /** `nusic-media://thumb/<id>`: a preview card's cached thumbnail. */
  thumb(id: string): MediaTarget | null;
  /** `nusic-media://preview/<token>`: a Find music preview clip. */
  clip(token: string): MediaTarget | null;
  /**
   * YouTube's candidates for one query (the matcher, matching.md §1 step 3): from `match_cache`,
   * else one yt-dlp search under the rate budget. Never opens a view.
   */
  search: (query: string, signal: AbortSignal) => Promise<Result<Found[]>>;
  /**
   * Queues links an import matched, each its own song (3.2). `quiet`: a linked playlist's
   * re-check asked, so nothing opens a dialog or a view (phase-3 §3.6).
   */
  queueMatched: (urls: string[], quiet?: boolean) => Promise<Result<void>>;
  /**
   * A playlist's or channel's entries, for a linked playlist's re-check (phase-3 §3.6): one
   * resolve under the site's budget, in Network Activity; never a dialog or a view. `items`: only
   * the first entries (a channel's newest uploads).
   */
  listEntries: (url: string, items?: number) => Promise<Result<Listed>>;
  /** A remote thumbnail through the image cache (ADR-138): its `nusic-media://thumb/…` URL. */
  thumbnail: (url: string) => Promise<string | null>;
  /**
   * A review candidate's clip (3.3): main read the video from its own match_candidates, so it is
   * offered as a search's result is (ADR-143).
   */
  previewVideo: (id: string, durationS: number | null) => Promise<Result<void>>;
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
/** The user said no in a native dialog: nothing ran, and the sheet keeps the link waiting. */
const DECLINED: Result<never> = { ok: false, error: fail('DECLINED', 'error.import.declined') };
const errno = (e: unknown): string | undefined => (e as NodeJS.ErrnoException | null)?.code;
const youtube = (source: string): boolean => bucketOf(source) === 'youtube';
/** Network Activity's host for a search or a preview clip: both ask YouTube. */
const YOUTUBE_HOST = 'www.youtube.com';
/** A search's results are kept this long (matching.md §1 step 3). */
const CACHE_MS = 30 * 24 * HOUR;
const CachedSchema = z.array(FoundSchema).max(100);
const clipUrl = (token: string): string => `${SCHEME_MEDIA}://preview/${token}`;

/** What yt-dlp may leave in staging: the audio in each format it extracts to, and a thumbnail. */
const AUDIO = new Set(['.mp3', '.m4a', '.opus', '.ogg', '.flac', '.wav']);
const IMAGE = new Set(['.jpg', '.jpeg', '.png', '.webp']);
/** A chapter's file: `<id>.<section number, 3 digits>.<ext>` (ytdlp-runner.md §1). */
const CHAPTER_FILE = /\.(\d{3})\.[a-z0-9]+$/i;

/** A line of tool output for a job's or a look-up's log: redacted, cut short, the last kept. */
function keepLine(lines: string[], line: string): void {
  lines.push(redact(line).slice(0, 500));
  if (lines.length > LOG_KEPT) lines.shift();
}
/** A yt-dlp run as the debug report shows it, redacted before it is kept (ADR-148). */
const command = (args: readonly string[]): string[] => ['yt-dlp', ...args].map(redact);
/** Failed look-ups kept for their cards' Details: the import sheet's limit, twice over. */
const TRACES_KEPT = 2 * MAX_LINKS;

/**
 * The audio files and the thumbnail yt-dlp left in staging. Its own printed paths are never used
 * (phase-2 §2.4 step 1); the tagger utility checks the audio is audio before writing to it, and
 * the tasks window checks the thumbnail.
 */
async function staged(staging: string): Promise<{ audio: string[]; thumb: string | null }> {
  const files = (await readdir(staging, { withFileTypes: true })).filter((e) => e.isFile());
  const of = (exts: Set<string>): string[] =>
    files
      .filter((e) => exts.has(extname(e.name).toLowerCase()))
      .map((e) => join(staging, e.name))
      .sort();
  return { audio: of(AUDIO), thumb: of(IMAGE)[0] ?? null };
}

/**
 * The link yt-dlp should get for a playlist entry. Internet Archive entries link the raw file,
 * which yt-dlp would read as a bare download without the item's tags; the item page for that
 * file is what single links use too (ADR-132).
 */
function entryUrl(e: Entry, source: Source): string | null {
  if (source === 'internet-archive' && e.id.includes('/'))
    return `https://archive.org/details/${e.id.split('/').map(encodeURIComponent).join('/')}`;
  return e.url ?? e.webpage_url ?? null;
}

/** One file to tag and file: the whole download, or one of its chapters. */
interface Piece {
  audio: string;
  info: TrackInfo;
  sourceId: string;
  durationS: number | null;
}

/** A chapter's tags (§2.4 step 1): its title, numbered, on an album named after the video. */
function chapterInfo(base: TrackInfo, c: Chapter, n: number, total: number): TrackInfo {
  return {
    ...base,
    title: tagText(c.title ?? '') || `${base.title} ${String(n)}`,
    album: base.album ?? base.title,
    albumArtists: base.albumArtists.length > 0 ? base.albumArtists : base.artists.slice(0, 1),
    track: n,
    trackTotal: total,
    disc: null,
    discTotal: null,
  };
}

export function createDownloads(deps: DownloadsDeps): Downloads {
  const { settings, userData, sqlite } = deps;
  const stagingRoot = join(userData, 'staging');
  const timeouts = deps.timeouts ?? TIMEOUTS;
  const spacing = deps.spacing ?? SPACING;
  const store = new JobStore(sqlite);
  store.recover();
  const thumbs = createThumbs(deps.http, join(userData, 'cache', 'thumbs'));
  // Covers are kept for good (services.md); MusicBrainz is spaced a second apart.
  const musicbrainz =
    deps.musicbrainz ??
    createMusicBrainz({ http: deps.http, cacheDir: join(userData, 'cache', 'caa') });
  /** "Other (experimental)" links the user confirmed in this session (ADR-131). */
  const tried = new Set<string>();
  /** Lookups, searches and preview clips in flight, stopped at quit. */
  const looking = new Set<AbortController>();
  /** Every video a search offered this session, with its length: the only ones a preview takes. */
  const offered = new Map<string, number | null>();
  /** Preview clips (ADR-143): kept for the session, the folder emptied at launch. */
  const clipsRoot = join(userData, 'cache', 'previews');
  const clipsCleared = rm(clipsRoot, { recursive: true, force: true }).catch(() => undefined);
  /** Each clip's file by its token, and each video's token. */
  const clips = new Map<string, string>();
  const clipOf = new Map<string, string>();
  /** The preview being fetched: the next one, or Stop, aborts it. */
  let previewing: AbortController | null = null;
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
    cached: sqlite
      .prepare('SELECT results_json FROM match_cache WHERE query_norm = ? AND fetched_at > ?')
      .pluck(),
    cache: sqlite.prepare(
      'INSERT OR REPLACE INTO match_cache (query_norm, results_json, fetched_at) VALUES (?, ?, ?)',
    ),
  };
  // Searches older than the cache's 30 days go at launch.
  sqlite.prepare('DELETE FROM match_cache WHERE fetched_at <= ?').run(Date.now() - CACHE_MS);

  // Quitting must not refill the budget: replay the last hour of yt-dlp runs (ADR-111).
  const runs = sqlite
    .prepare(
      `SELECT at, host FROM net_log WHERE purpose IN ('yt-dlp', 'yt-dlp-search') AND at > ? ORDER BY at`,
    )
    .all(Date.now() - HOUR) as { at: number; host: string }[];
  const perBucket = new Map<string, number[]>();
  for (const r of runs) {
    if (r.host === SPONSORBLOCK_HOST) continue; // a run's SponsorBlock row, not a site's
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
    // A paused site is listed with nothing queued too: a look-up card says when to try again.
    const buckets = new Set([
      ...queued.keys(),
      ...[...live.values()].map((j) => bucketOf(j.source)),
      ...budget.paused(),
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

  /**
   * Each binary the download needs, verified; a search needs yt-dlp alone (ADR-012). With
   * `guide`, a missing one opens Download tools.
   */
  async function findTools(forYoutube: boolean | 'search', guide: boolean): Promise<Result<Tools>> {
    const need: ToolBinary[] =
      forYoutube === 'search'
        ? ['yt-dlp']
        : ['yt-dlp', 'ffmpeg', 'ffprobe', ...(forYoutube ? ['deno' as const] : [])];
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
    if (forYoutube !== 'search' && dirname(ffmpeg) !== dirname(ffprobe)) {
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

  const allowLocal = (): boolean => settings.get('network.allowLocalSources');
  const dnsScreen = (raw: string): ReturnType<typeof screenImportUrl> =>
    screenImportUrl(raw, {
      allowLocal: allowLocal(),
      offline: settings.get('network.offline'),
      ...(deps.lookup ? { lookup: deps.lookup } : {}),
    });
  /** Already in the library: the item, or its first chapter. */
  const known = (kind: string, id: string): boolean =>
    q.known.get(kind, id) !== undefined || q.known.get(kind, `${id}#1`) !== undefined;

  /**
   * Before a yt-dlp run outside the queue (a look-up, a search, a preview): one token per request
   * from the site's budget, waited for, and one Network Activity row each, which the HTTP client
   * never sees (ADR-109, ADR-111). A site that asked to slow down isn't asked again until it said
   * (§2.3): that fails at once.
   */
  async function contact(
    source: string,
    host: string,
    requests: number,
    signal: AbortSignal,
    purpose: 'yt-dlp' | 'yt-dlp-search' = 'yt-dlp',
  ): Promise<Result<void>> {
    const bucket = bucketOf(source);
    if (budget.resumeAt(bucket) !== null) return err('RATE_LIMITED', 'error.download.rateLimited');
    for (let i = 0; i < requests; i++) {
      while (!budget.take(bucket)) {
        await new Promise((r) => setTimeout(r, budget.tokenWait(bucket)));
        if (signal.aborted) return err('CANCELED', 'error.download.canceled');
      }
      deps.record({
        at: Date.now(),
        host,
        purpose,
        bytesOut: 0,
        bytesIn: 0,
        status: null,
      });
    }
    return ok(undefined);
  }

  /** A bot check or HTTP 429 pauses the site for look-ups, searches and jobs alike (§2.3). */
  function slowDown(e: AppError, source: string): void {
    if (!SLOW_DOWN.has(e.code)) return;
    budget.backoff(bucketOf(source));
    interrupt(bucketOf(source));
    if (!stopped) deps.publishQueue(queueState()); // when it resumes, for the UI
  }

  /**
   * The one-time legal notice (ADR-104), before anything is downloaded. Asked once at a time:
   * a second press while it is open waits for the same answer.
   */
  let asking: Promise<boolean> | null = null;
  function agreed(again = false): Promise<boolean> {
    if (!again && settings.get('downloads.noticeAccepted')) return Promise.resolve(true);
    asking ??= deps
      .ask({
        message: t('download.notice.title'),
        detail: t('download.notice.detail'),
        yes: t('download.notice.agree'),
      })
      .then(async (yes) => {
        if (yes) await settings.set('downloads.noticeAccepted', true);
        return yes;
      })
      .finally(() => {
        asking = null;
      });
    return asking;
  }

  /**
   * "Other (experimental)": a site that isn't a known extractor is confirmed per link in a native
   * dialog, once a session (security.md §4, §7; ADR-131).
   */
  async function tryOther(s: ScreenedUrl): Promise<boolean> {
    if (s.source !== 'other' || tried.has(s.href)) return true;
    const yes = await deps.ask({
      message: t('import.other.title'),
      detail: t('import.other.detail', { host: s.host, url: s.href }),
      yes: t('import.other.yes'),
    });
    if (yes) tried.add(s.href);
    return yes;
  }

  /**
   * Resolves a link for its preview card (phase-2 §2.5). A link from outside or dropped on the
   * window is only shown until the user confirms it here in a native dialog (ADR-107, ADR-131);
   * then the same checks as a download, one token from the site's budget and one yt-dlp run,
   * whose command and output go into `trace`.
   */
  async function lookUp(raw: string, dropped: boolean, trace: JobLog): Promise<Result<void>> {
    const link = raw.trim();
    const screened = screenUrl(link, allowLocal());
    if (!screened.ok) return screened;
    const { href, host, source } = screened.value;
    if (settings.get('network.offline')) return err('NET_OFFLINE', 'error.net.offline');
    if (dropped || deps.outside.has(href)) {
      const sure = await deps.ask({
        message: t('import.outside.title'),
        detail: t('import.outside.detail', { url: href }),
        yes: t('import.outside.yes'),
      });
      if (!sure) return DECLINED;
      deps.outside.delete(href);
    }
    if (!(await tryOther(screened.value))) return DECLINED;
    const tools = await findTools(youtube(source), true);
    if (!tools.ok) return tools;
    const checked = await dnsScreen(link);
    if (!checked.ok) return checked;

    const abort = new AbortController();
    looking.add(abort);
    const dir = join(stagingRoot, `lookup-${ulid()}`);
    try {
      const allowed = await contact(source, host, 1, abort.signal);
      if (!allowed.ok) return allowed;
      await cleaned;
      await mkdir(dir, { recursive: true });
      const args = resolveArgs(
        { deno: tools.value.deno, cacheDir: join(userData, 'cache', 'yt-dlp') },
        href,
      );
      trace.commands.push(command(args));
      const r = await resolveUrl(
        tools.value.ytdlp,
        args,
        {
          cwd: dir,
          env: toolEnv({ userData, tmpDir: dir, toolDirs: [] }),
          signal: abort.signal,
          onLog: (line) => {
            keepLine(trace.lines, line);
          },
        },
        timeouts,
      );
      if (!r.ok) {
        slowDown(r.error, source);
        return r;
      }
      budget.succeeded(bucketOf(source));
      if (isLive(r.value)) return err('LIVE', 'error.download.live');
      const preview = previewOf(link, screened.value, r.value);
      if (stopped) return ok(undefined);
      deps.previewed(preview);
      // The card shows now; its thumbnail follows if the site has one.
      const art = r.value.thumbnail ?? r.value.thumbnails?.at(-1)?.url;
      if (art)
        void thumbs.cache(art).then((thumb) => {
          if (thumb && !stopped) deps.previewed({ ...preview, thumb });
        });
      return ok(undefined);
    } finally {
      looking.delete(abort);
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /**
   * A linked playlist's list, read again (phase-3 §3.6): the checks of a look-up without its
   * questions, one token from the site's budget and one Network Activity row. Entries are
   * screened as a preview's are, and keyed as `track_sources` keys their downloads.
   */
  async function listEntries(raw: string, items?: number): Promise<Result<Listed>> {
    const screened = screenUrl(raw, allowLocal());
    if (!screened.ok) return screened;
    const { href, host, source } = screened.value;
    if (settings.get('network.offline')) return err('NET_OFFLINE', 'error.net.offline');
    // Only the sites a link can follow (phase-3 §3.6); Spotify is read through its own client.
    const site = linkSite(href);
    if (site === null || site === 'spotify') return err('LINK_UNKNOWN_SITE', 'error.linked.site');
    const tools = await findTools(youtube(source), false);
    if (!tools.ok) return tools;
    const checked = await dnsScreen(href);
    if (!checked.ok) return checked;
    const abort = new AbortController();
    looking.add(abort);
    const dir = join(stagingRoot, `list-${ulid()}`);
    try {
      const allowed = await contact(source, host, 1, abort.signal);
      if (!allowed.ok) return allowed;
      await cleaned;
      await mkdir(dir, { recursive: true });
      const r = await resolveUrl(
        tools.value.ytdlp,
        resolveArgs(
          { deno: tools.value.deno, cacheDir: join(userData, 'cache', 'yt-dlp') },
          href,
          items,
        ),
        {
          cwd: dir,
          env: toolEnv({ userData, tmpDir: dir, toolDirs: [] }),
          signal: abort.signal,
          onLog: () => undefined,
        },
        timeouts,
      );
      if (!r.ok) {
        slowDown(r.error, source);
        return r;
      }
      budget.succeeded(bucketOf(source));
      if (!isPlaylist(r.value)) return err('LINK_NOT_LIST', 'error.linked.notList');
      const entries: ListedEntry[] = [];
      for (const e of r.value.entries ?? []) {
        const url = entryUrl(e, source);
        const es = url === null ? null : screenUrl(url, allowLocal());
        // As in a preview: another unknown site's entries are left out.
        if (!es?.ok || es.value.source === 'other') continue;
        entries.push({
          kind: bucketOf(es.value.source),
          id: e.id,
          url: es.value.href,
          title: tagText(e.track ?? e.title ?? e.id) || e.id,
          artist: tagText(e.channel ?? e.uploader ?? '', 500) || null,
          durationS: e.duration ?? null,
        });
      }
      return ok({
        title: tagText(r.value.title ?? r.value.id) || r.value.id,
        uploader: tagText(r.value.uploader ?? r.value.channel ?? '', 500) || null,
        entries,
      });
    } finally {
      looking.delete(abort);
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** A search's results from `match_cache`, if it ran in the last 30 days. */
  function cached(query: string): Found[] | null {
    const json = q.cached.get(normalize(query), Date.now() - CACHE_MS) as string | undefined;
    if (json === undefined) return null;
    try {
      return CachedSchema.safeParse(JSON.parse(json)).data ?? null;
    } catch {
      return null;
    }
  }

  /**
   * YouTube's candidates for each query (ADR-012, ADR-161): the ones searched in the last 30 days
   * from `match_cache`, the rest in one yt-dlp run with a target each, one token from YouTube's
   * budget and one Network Activity row per target. A target whose page didn't come back is
   * null and not cached. `guide` opens Download tools when yt-dlp is missing (Find music).
   */
  async function searchNow(
    queries: readonly string[],
    o: { guide: boolean; signal?: AbortSignal },
  ): Promise<Result<(Found[] | null)[]>> {
    const answers = queries.map(cached);
    const missing = queries.filter((_, i) => answers[i] === null);
    if (missing.length === 0) return ok(answers);
    if (settings.get('network.offline')) return err('NET_OFFLINE', 'error.net.offline');
    const tools = await findTools('search', o.guide);
    if (!tools.ok) return tools;
    const abort = new AbortController();
    const outer = o.signal;
    const relay = (): void => {
      abort.abort();
    };
    outer?.addEventListener('abort', relay);
    if (outer?.aborted) abort.abort();
    looking.add(abort);
    const dir = join(stagingRoot, `search-${ulid()}`);
    try {
      const allowed = await contact(
        'youtube',
        YOUTUBE_HOST,
        missing.length,
        abort.signal,
        'yt-dlp-search',
      );
      if (!allowed.ok) return allowed;
      await cleaned;
      await mkdir(dir, { recursive: true });
      const r = await searchUrls(
        tools.value.ytdlp,
        searchArgs({ cacheDir: join(userData, 'cache', 'yt-dlp') }, missing),
        { cwd: dir, env: toolEnv({ userData, tmpDir: dir, toolDirs: [] }), signal: abort.signal },
        timeouts,
      );
      if (!r.ok) {
        slowDown(r.error, 'youtube');
        return r;
      }
      budget.succeeded('youtube');
      const pages = pagesByQuery(r.value);
      const at = Date.now();
      return ok(
        queries.map((query, i) => {
          const page = answers[i] ?? pages.get(normalize(query)) ?? null;
          // An empty answer may be a passing hiccup: it is asked again next time.
          if (page && page.length > 0 && answers[i] === null && !stopped)
            q.cache.run(normalize(query), JSON.stringify(page), at);
          return page;
        }),
      );
    } finally {
      outer?.removeEventListener('abort', relay);
      looking.delete(abort);
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Searches run one at a time, Find music's and an import's alike (matching.md §1). */
  let lane: Promise<unknown> = Promise.resolve();
  function searchFor(
    queries: readonly string[],
    o: { guide: boolean; signal?: AbortSignal },
  ): Promise<Result<(Found[] | null)[]>> {
    const run = lane.then(() => searchNow(queries, o));
    lane = run.catch(() => undefined);
    return run;
  }

  /**
   * Find music (phase-2 §2.6, ADR-140): YouTube's candidates for a typed query, ranked (ADR-141)
   * and sent as `find.results`; thumbnails follow. Two targets, so two tokens from YouTube's
   * budget unless `match_cache` has them (ADR-161). Only an explicit search runs: nothing
   * searches as the user types.
   */
  async function search(raw: string): Promise<Result<void>> {
    const query = cleanQuery(raw);
    if (query === '') return err('FIND_EMPTY', 'error.find.empty');
    const r = await searchFor(findQueries(query), { guide: true });
    if (!r.ok) return r;
    const [hinted, plain] = r.value;
    const ranked = rank(query, hinted ?? [], plain ?? []).slice(0, CANDIDATES_MAX);
    for (const f of ranked) offered.set(f.id, f.durationS);
    // "In library" is asked again each time: a download may have landed since.
    const send = (candidates: Candidate[]): void => {
      if (stopped) return;
      deps.found({
        query: raw,
        candidates: candidates.map((c) => ({ ...c, inLibrary: known('youtube', c.id) })),
      });
    };
    const candidates: Candidate[] = ranked.map((f) => ({
      id: f.id,
      title: f.title,
      // A video's artist is its channel; an art track's are its credits (ADR-141).
      artists: f.artTrack || !f.channel ? f.artists.slice(0, 20) : [f.channel],
      durationS: f.durationS,
      kind: f.artTrack ? 'song' : 'video',
      variant: f.variant,
      inLibrary: false,
      thumb: null,
    }));
    send(candidates);
    // The cards show now; their thumbnails follow, from the image host (not the site's budget).
    void Promise.all(
      ranked.map((f) => (f.thumbnail ? thumbs.cache(f.thumbnail) : Promise.resolve(null))),
    ).then((urls) => {
      send(candidates.map((c, i) => ({ ...c, thumb: urls[i] ?? null })));
    });
    return ok(undefined);
  }

  /**
   * A 15-second clip of a video a search offered, for the preview deck (phase-2 §2.6, ADR-143):
   * a download of one section, the original codec, into the session's clip cache. A video's clip
   * is fetched once; the newest preview wins, and the one before it is stopped.
   */
  async function preview(id: string): Promise<Result<void>> {
    if (!offered.has(id)) return err('FIND_UNKNOWN', 'error.find.unknown');
    previewing?.abort();
    const abort = new AbortController();
    previewing = abort;
    const had = clipOf.get(id);
    if (had) {
      deps.playClip(clipUrl(had));
      return ok(undefined);
    }
    // The clip playing now stops while the next one is fetched.
    deps.playClip(null);
    if (settings.get('network.offline')) return err('NET_OFFLINE', 'error.net.offline');
    if (!(await agreed())) return ok(undefined);
    const tools = await findTools(true, true);
    if (!tools.ok) return tools;
    // A newer preview, or Stop, came while the notice or the tools were being asked about.
    if (abort.signal.aborted) return err('CANCELED', 'error.download.canceled');
    looking.add(abort);
    const token = randomBytes(16).toString('hex');
    const dir = join(clipsRoot, token);
    const tmp = join(dir, '.tmp');
    try {
      const allowed = await contact('youtube', YOUTUBE_HOST, 1, abort.signal);
      if (!allowed.ok) return allowed;
      await clipsCleared;
      await mkdir(tmp, { recursive: true });
      const durationS = offered.get(id) ?? null;
      const r = await downloadUrl(
        tools.value.ytdlp,
        downloadArgs(
          {
            deno: tools.value.deno,
            cacheDir: join(userData, 'cache', 'yt-dlp'),
            ffmpegDir: dirname(tools.value.ffmpeg),
            staging: dir,
            tmp,
            format: 'original',
            mp3Quality: 'v0',
            // ytdlp-runner.md §1: 0:30–0:45, or the first 15 s of a song shorter than that.
            section: clipSection(durationS),
          },
          watchUrl(id),
        ),
        {
          cwd: dir,
          env: toolEnv({ userData, tmpDir: tmp, toolDirs: [] }),
          signal: abort.signal,
          durationS: 15,
          onStage: () => undefined,
        },
        timeouts,
      );
      if (!r.ok) {
        slowDown(r.error, 'youtube');
        return r;
      }
      budget.succeeded('youtube');
      const [file] = (await staged(dir)).audio;
      if (!file) return err('NOTHING_DOWNLOADED', 'error.download.nothing');
      clips.set(token, file);
      clipOf.set(id, token);
      if (!stopped && previewing === abort) deps.playClip(clipUrl(token));
      return ok(undefined);
    } finally {
      looking.delete(abort);
      if (previewing === abort) previewing = null;
      await rm(clips.has(token) ? tmp : dir, { recursive: true, force: true }).catch(
        () => undefined,
      );
    }
  }

  /** The preview card for a resolved link; a playlist lists the entries Download may queue. */
  function previewOf(link: string, s: ScreenedUrl, r: Resolved): Preview {
    const playlist = isPlaylist(r);
    const entries: PreviewEntry[] = [];
    const seen = new Set<string>();
    const listed = playlist ? (r.entries ?? []) : [];
    // Entries past the first 5,000, or unreadable, never got here.
    let skipped = Math.max(0, (r.playlist_count ?? 0) - listed.length);
    for (const e of listed) {
      const url = entryUrl(e, s.source);
      const es = url === null ? null : screenUrl(url, allowLocal());
      // An entry on another unknown site would need its own confirmation: it is left out. So is
      // a second copy of one already listed.
      if (
        !es?.ok ||
        (es.value.source === 'other' && es.value.host !== s.host) ||
        seen.has(es.value.href)
      ) {
        skipped++;
        continue;
      }
      seen.add(es.value.href);
      entries.push({
        url: es.value.href,
        title: tagText(e.track ?? e.title ?? e.id) || e.id,
        durationS: e.duration ?? null,
        inLibrary: known(bucketOf(es.value.source), e.id),
      });
    }
    const tags = playlist ? null : trackInfo(r);
    const chapters = playlist ? [] : (r.chapters ?? []);
    const [first] = chapters;
    return {
      link,
      url: s.href,
      source: s.source,
      experimental: s.source === 'other',
      title: tagText(r.title ?? r.id) || r.id,
      uploader: tagText(r.uploader ?? r.channel ?? '', 500) || null,
      durationS: r.duration ?? null,
      thumb: null,
      tags,
      chapterTags:
        tags && first && chapters.length > 1 ? chapterInfo(tags, first, 1, chapters.length) : null,
      inLibrary: !playlist && known(bucketOf(s.source), r.id),
      chapters: chapters.length,
      entries,
      count: playlist ? Math.max(r.playlist_count ?? 0, listed.length) : null,
      skipped,
    };
  }

  /**
   * The checks before a link, or the playlist entries chosen from its preview, join the queue
   * with the import's options (phase-2 §2.5). Declining a dialog is not an error.
   */
  async function start(
    raw: string,
    entries: string[] | undefined,
    chosen: ChosenOptions = {},
    /** The entries are separate songs (an import's matches), not one playlist's tracks. */
    separate = false,
    /** Asked by a background re-check: no dialog, no view (phase-3 §3.6). */
    quiet = false,
  ): Promise<Result<void>> {
    const link = raw.trim();
    const screened = screenUrl(link, allowLocal());
    if (!screened.ok) return screened;
    if (settings.get('network.offline')) return err('NET_OFFLINE', 'error.net.offline');
    // A background queue asks nothing: not the notice, not "Other", not a link from outside.
    if (
      quiet &&
      (screened.value.source === 'other' ||
        !settings.get('downloads.noticeAccepted') ||
        deps.outside.has(screened.value.href))
    )
      return err('NOTICE_PENDING', 'error.linked.notice');
    if (deps.outside.has(screened.value.href)) {
      const sure = await deps.ask({
        message: t('download.outside.title'),
        detail: t('download.outside.detail', { url: screened.value.href }),
        yes: t('download.outside.yes'),
      });
      if (!sure) return ok(undefined);
      deps.outside.delete(screened.value.href);
    }
    if (!(await tryOther(screened.value))) return ok(undefined);
    // A playlist's entries on its own site or a known one; anything else was left out of the
    // preview and is left out here too.
    const items = new Map<string, ScreenedUrl>();
    for (const e of entries ?? [link]) {
      const es = screenUrl(e, allowLocal());
      if (es.ok && (es.value.source !== 'other' || es.value.host === screened.value.host))
        items.set(es.value.href, es.value); // the same entry twice is queued once
    }
    if (items.size === 0) return err('IMPORT_URL_INVALID', 'error.importUrl.invalid');
    if (!(await agreed())) return ok(undefined);
    const tools = await findTools(
      [...items.values()].some((i) => youtube(i.source)),
      !quiet,
    );
    if (!tools.ok) return tools;
    const rootId = chosen.rootId ?? settings.get('downloads.destination');
    if (!deps.library.managedRoot(rootId)) {
      if (!quiet) deps.nav('folders');
      return err('NO_MANAGED_FOLDER', 'error.download.noManagedFolder');
    }
    // Resolving names is the first network I/O, after every confirmation (security.md §4): once
    // per host, and a host that resolves locally takes its entries with it.
    const hosts = new Map<string, Awaited<ReturnType<typeof dnsScreen>>>();
    const queued: ScreenedUrl[] = [];
    for (const i of items.values()) {
      const checked = hosts.get(i.host) ?? (await dnsScreen(i.href));
      hosts.set(i.host, checked);
      if (!checked.ok) {
        if (entries === undefined) return checked;
        continue;
      }
      // The same link twice at once would download twice: the duplicate guard looks at the library.
      if (!q.pending.get(i.href)) queued.push(i);
    }
    if (queued.length === 0) {
      const refused = [...hosts.values()].find((h) => !h.ok);
      return refused ?? err('DOWNLOAD_PENDING', 'error.download.pending');
    }
    const asked = chosen.playlist ?? null;
    // A new playlist made from a playlist link remembers it, to be linked later (phase-3 §3.6).
    const site = linkSite(screened.value.href);
    const origin =
      entries !== undefined && !separate && site !== null && site !== 'spotify'
        ? screened.value.href
        : undefined;
    const playlistId =
      asked === null
        ? null
        : 'id' in asked
          ? deps.playlists.exists(asked.id)
            ? asked.id
            : null
          : deps.playlists.create(asked.name, origin);
    // Every choice is fixed now: changing a setting later doesn't change queued jobs (ADR-121).
    const choices: JobChoices = {
      rootId,
      template: chosen.template ?? null,
      splitChapters: chosen.splitChapters ?? settings.get('downloads.splitChapters'),
      musicbrainz: chosen.musicbrainz ?? settings.get('downloads.musicbrainz'),
      sponsorblock: chosen.sponsorblock ?? settings.get('downloads.sponsorblock'),
      playlistId,
      group: entries === undefined || separate ? null : screened.value.href,
    };
    emit(
      store.add(
        queued.map((i) => ({
          url: i.href,
          source: i.source,
          format: chosen.format ?? settings.get('downloads.format'),
          mp3Quality: chosen.mp3Quality ?? settings.get('downloads.mp3Quality'),
          choices,
        })),
      ),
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
    sourceId: string,
  ): {
    status: 'skipped_duplicate' | 'needs_review';
    error: AppError;
    trackId: number | null;
  } | null {
    // "Download anyway" answered every question below.
    if (job.confirmed) return null;
    const kind = bucketOf(job.source); // YouTube Music items are YouTube videos: one ID space
    // A video split by chapters is excluded by its own ID as well as its first chapter's.
    if (q.excluded.get(kind, sourceId) || q.excluded.get(kind, r.id))
      return {
        status: 'skipped_duplicate',
        error: fail('EXCLUDED', 'error.download.excluded'),
        trackId: null,
      };
    const known = q.known.get(kind, sourceId) as { track_id: number } | undefined;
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
   * A cover squared by the tasks window (§2.4 step 4): the thumbnail yt-dlp wrote, or the Cover
   * Art Archive's front. Any failure means no cover, never a failed download.
   */
  async function coverFrom(thumb: string | Uint8Array | null): Promise<Tags['cover']> {
    if (!thumb) return null;
    try {
      if (typeof thumb === 'string' && (await stat(thumb)).size > COVER_MAX_BYTES) return null;
      const bytes = typeof thumb === 'string' ? await readFile(thumb) : thumb;
      if (!imageMime(bytes)) return null;
      const r = await deps.squareArt(bytes);
      if (r.ok) return { data: r.bytes, mime: 'image/jpeg' };
      log.info('a download has no cover:', r.reason);
    } catch (e) {
      log.warn('a download has no cover; the tasks window is unavailable', e);
    }
    return null;
  }

  /** What the file's tags say (§2.4 step 6). */
  const tagsFor = (info: TrackInfo, done: Done, url: string, cover: Tags['cover']): Tags => ({
    title: info.title,
    artists: info.artists,
    album: info.album,
    albumArtists: info.albumArtists,
    track: info.track ? { no: info.track, total: info.trackTotal } : null,
    disc: info.disc ? { no: info.disc, total: info.discTotal } : null,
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
    // What "Details" and the debug report show: this run's tool output and commands (ADR-148).
    const trace: JobLog = { lines: [], commands: [] };
    const keep = (line: string): void => {
      keepLine(trace.lines, line);
    };
    // yt-dlp's own requests bypass the HTTP client: each run is one row with its site's host,
    // and one token from the site's budget. Set once the URL is screened.
    let host = '';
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
        // settings.json is often on the same full disk: then the queue isn't paused, and each
        // job left fails the same way, but the app goes on (ADR-581).
        void settings.set('downloads.paused', true).then((r) => {
          if (!r.ok) log.warn('downloads not paused: the setting was not saved', r.error.code);
        });
      }
      save({ ...idle, status: 'failed', ...patch, error: e, attempts: job.attempts + 1 });
      if (patch.status === undefined) log.warn('download failed', e.code);
    };

    try {
      save({ ...idle, status: 'resolving', stage: 'resolving' });
      // A job from a database Nusic didn't write (a restored backup, a portable library) is
      // checked again here, where its ID becomes a folder that is emptied and its URL is fetched
      // (ADR-570): never a folder outside staging, never a URL the queue would refuse.
      if (!isInside(staging, stagingRoot)) {
        end(fail('SECURITY_PATH', 'error.download.securityPath'));
        return;
      }
      const screened = screenUrl(url, allowLocal());
      if (!screened.ok) {
        end(screened.error);
        return;
      }
      host = screened.value.host;
      await cleaned;
      await rm(staging, { recursive: true, force: true });
      await mkdir(tmp, { recursive: true });
      const tools = await findTools(youtube(job.source), false);
      if (!tools.ok) {
        end(tools.error);
        return;
      }
      const root = deps.library.managedRoot(job.choices.rootId);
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
      const resolveWith = resolveArgs(o, url);
      trace.commands.push(command(resolveWith));
      const resolved = await resolveUrl(tools.value.ytdlp, resolveWith, ctx, timeouts);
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
      // Split only what has chapters to split by (§2.4 step 1); each gets `<id>#<n>` as its ID.
      const chapters =
        job.choices.splitChapters && (resolved.value.chapters?.length ?? 0) > 1
          ? (resolved.value.chapters ?? [])
          : null;
      const asked = guard(
        job,
        resolved.value,
        meta,
        chapters ? `${resolved.value.id}#1` : resolved.value.id,
      );
      if (asked) {
        end(asked.error, { ...named, status: asked.status, trackId: asked.trackId });
        // The same video is in the library already: an import waiting for it has its track.
        if (asked.error.code === 'DUPLICATE' && asked.trackId !== null && youtube(job.source))
          deps.downloaded?.(resolved.value.id, asked.trackId);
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
      // SponsorBlock knows YouTube videos only; yt-dlp asks it, so the row is written here. Not
      // with chapters: cutting segments first would drop or shorten chapters (ADR-137).
      const sponsorblock = job.choices.sponsorblock && youtube(job.source) && chapters === null;
      if (sponsorblock)
        deps.record({
          at: Date.now(),
          host: SPONSORBLOCK_HOST,
          purpose: 'yt-dlp',
          bytesOut: 0,
          bytesIn: 0,
          status: null,
        });
      const args = downloadArgs(
        // A larger item the user confirmed may take what the disk can spare (ADR-113).
        {
          ...o,
          format: job.format,
          mp3Quality: job.mp3Quality,
          sponsorblock,
          splitChapters: chapters !== null,
          ...(job.confirmed ? { maxFilesize: Math.max(MAX_FILESIZE, Math.floor(free / 2)) } : {}),
        },
        url,
      );
      trace.commands.push(command(args));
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
      const base = trackInfo(done.value);
      let pieces: Piece[];
      if (chapters) {
        // yt-dlp keeps the unsplit file beside the chapters; it is discarded with staging.
        const parts = files.audio.filter((f) => CHAPTER_FILE.test(f));
        if (parts.length !== chapters.length) {
          end(fail('NOTHING_DOWNLOADED', 'error.download.nothing'));
          return;
        }
        pieces = parts.map((audio, i) => {
          const c = chapters[i] ?? { start_time: 0, end_time: 0, title: null };
          return {
            audio,
            info: chapterInfo(base, c, i + 1, parts.length),
            sourceId: `${done.value.id}#${String(i + 1)}`,
            durationS: c.end_time - c.start_time,
          };
        });
      } else {
        const [audio] = files.audio;
        if (!audio || files.audio.length !== 1) {
          end(fail('NOTHING_DOWNLOADED', 'error.download.nothing'));
          return;
        }
        pieces = [
          {
            audio,
            info: base,
            sourceId: done.value.id,
            durationS: resolved.value.duration ?? done.value.duration ?? null,
          },
        ];
      }
      // Loudness analysis (§2.4 step 5) is 4.2's analyzer, which takes every track with no
      // measured loudness, newest first (ADR-124). Nothing to queue before it exists.
      let thumbCover: Promise<Tags['cover']> | undefined;
      for (const piece of pieces) {
        // MusicBrainz, when this import asked for it (§2.4 step 3): a video's chapters, or a
        // playlist's tracks, stay on one release.
        const found = job.choices.musicbrainz
          ? await musicbrainz.enrich(piece.info, piece.durationS, chapters ? id : job.choices.group)
          : null;
        if (found) piece.info = found.info;
        if (!taggable(piece.audio)) {
          log.warn('a download in a format with no tag writer is filed untagged');
          continue;
        }
        const front = found?.releaseId ? await musicbrainz.cover(found.releaseId) : null;
        const cover =
          (front && (await coverFrom(front))) ?? (await (thumbCover ??= coverFrom(files.thumb)));
        const media = (piece.durationS ?? 3600) * 1000;
        const tag = await deps.tagWriter.write(
          piece.audio,
          patchOf(tagsFor(piece.info, done.value, url, cover)),
          {
            within: staging,
            id3v2Version: settings.get('tags.id3v2Version'),
            preserve: false, // a file Nusic creates: the setting's version, no ID3v1 (§2.4)
            signal,
            // Like a post-processor (ytdlp-runner.md §3): a large file takes a while to copy.
            timeoutMs: Math.max(timeouts.ppMinMs, 1.5 * media),
          },
        );
        if (!tag.ok) {
          end(tag.error);
          return;
        }
      }
      if (signal.aborted) {
        end(CANCELED);
        return;
      }

      // From here on the files go into the library; a cancel no longer applies.
      const first = pieces[0]?.info ?? base;
      const artist = first.artists.join(', ');
      save({
        status: 'filing',
        stage: 'filing',
        title: chapters ? first.album : first.title,
        artist: artist || null,
      });
      const filedAs: { rootId: number; rel: string; piece: Piece }[] = [];
      const trackIds: number[] = [];
      /** Indexes the filed pieces and records their sources, so a retry finds them. */
      const indexFiled = async (): Promise<boolean> => {
        for (const f of filedAs.slice(trackIds.length)) {
          const trackId = await deps.library.index(f.rootId, f.rel);
          if (trackId === null) return false;
          trackIds.push(trackId);
          q.source.run(
            trackId,
            bucketOf(job.source),
            f.piece.sourceId,
            done.value.webpage_url ?? url,
            tools.value.version,
            Date.now(),
          );
          deps.sourced?.(bucketOf(job.source), f.piece.sourceId, trackId);
        }
        return true;
      };
      for (const piece of pieces) {
        const template =
          job.choices.template ??
          templateFor(
            piece.info,
            settings.get('library.namingTemplate'),
            settings.get('library.singlesTemplate'),
          );
        const where = pathFor(piece.info, template);
        const ext = extname(piece.audio).slice(1).toLowerCase();
        const into = await fileInto(root.path, where.dirs, where.stem, ext, piece.audio);
        if (!into.ok) {
          // Chapters filed before this one are in the library: they are indexed all the same.
          await indexFiled();
          end(into.error);
          return;
        }
        filed = true;
        filedAs.push({ rootId: root.id, rel: into.value.rel, piece });
      }

      save({ status: 'indexing', stage: 'indexing' });
      if (!(await indexFiled())) {
        end(fail('INDEX_FAILED', 'error.download.index'));
        return;
      }
      // ponytail: tracks join the playlist in the order their downloads finish, which can differ
      // from the playlist's with two at once; keep the entry index with the job if that matters.
      if (job.choices.playlistId !== null && deps.playlists.exists(job.choices.playlistId))
        deps.playlists.append(job.choices.playlistId, trackIds);
      save({ status: 'done', trackId: trackIds[0] ?? null, error: null });
      if (youtube(job.source))
        filedAs.forEach((f, i) => {
          const trackId = trackIds[i];
          if (trackId !== undefined) deps.downloaded?.(f.piece.sourceId, trackId);
        });
      log.info('downloaded and filed', pieces.length, 'track(s)', job.source);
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
      if (!stopped) store.setLog(id, trace);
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
  onMainCommand('downloads.start', ({ url, entries, options }) => {
    const next = starting.then(() => start(url, entries, options));
    starting = next.catch(() => undefined);
    return next;
  });
  // Onboarding's legal step (ADR-513): the same notice, the same setting, asked once. From the
  // palette it shows again, to be read again.
  onMainCommand('downloads.notice', async (_, origin) => {
    await agreed(origin === 'palette');
    return ok(undefined);
  });
  // One lookup at a time too: each may ask, and each is a yt-dlp run against a site.
  let lookups: Promise<unknown> = Promise.resolve();
  /** Failed look-ups by link, newest last: their cards' Details and debug reports (ADR-148). */
  const traces = new Map<string, Trace>();
  onMainCommand('import.lookUp', ({ url, dropped }) => {
    const next = lookups.then(async () => {
      const trace: JobLog = { lines: [], commands: [] };
      const r = await lookUp(url, dropped === true, trace);
      const link = url.trim();
      traces.delete(link);
      if (!r.ok && r.error.code !== 'DECLINED') {
        traces.set(link, { ...trace, code: r.error.code });
        for (const old of traces.keys()) {
          if (traces.size <= TRACES_KEPT) break;
          traces.delete(old);
        }
      }
      return r;
    });
    lookups = next.catch(() => undefined);
    return next;
  });
  // Searches share the look-ups' line: each is a yt-dlp run against a site, asked for by the user.
  onMainCommand('find.search', ({ query }) => {
    const next = lookups.then(() => search(query));
    lookups = next.catch(() => undefined);
    return next;
  });
  onMainCommand('find.preview', ({ id }) => preview(id));
  onMainCommand('find.stopPreview', () => {
    previewing?.abort();
    deps.playClip(null);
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
    // Retrying one that asked (a duplicate, a long or large item) is the answer "Download anyway";
    // one over the size cap is "Raise the limit and retry" (ytdlp-runner.md §6, ADR-113).
    const answered =
      job.status === 'needs_review' ||
      job.status === 'skipped_duplicate' ||
      job.error?.code === 'TOO_LARGE';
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
  // A failed download's or look-up's debug report, on the clipboard (phase-2 §2.7, ADR-148).
  onMainCommand('downloads.copyReport', async (of) => {
    const job = 'id' in of ? store.get(of.id) : undefined;
    const trace = 'link' in of ? traces.get(of.link.trim()) : undefined;
    if (!job && !trace) return err('REPORT_UNKNOWN', 'error.download.reportUnknown');
    const url = job?.url ?? ('link' in of ? of.link.trim() : '');
    const text = debugReport({
      app: deps.about(),
      tools: (await deps.tools.status()).tools,
      subject: {
        kind: job ? 'download' : 'look-up',
        url,
        site: job?.source ?? siteOf(url),
        status: job?.status ?? 'failed',
        error: job ? (job.error?.code ?? null) : (trace?.code ?? null),
        attempts: job?.attempts ?? null,
      },
      ...(job ? store.log(job.id) : (trace ?? { lines: [], commands: [] })),
      now: Date.now(),
    });
    await deps.copy(text);
    deps.notify({ level: 'info', messageKey: 'notice.download.reportCopied' });
    return ok(undefined);
  });

  scheduler.pump();

  return {
    list: () => ({
      jobs: store.all().map((j) => forUi(live.get(j.id) ?? j)),
      queue: queueState(),
    }),
    log: (of) => ('id' in of ? store.log(of.id).lines : (traces.get(of.link.trim())?.lines ?? [])),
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
    ready: cleaned,
    stop() {
      stopped = true;
      scheduler.stop(QUIT);
      for (const a of looking) a.abort();
    },
    thumb: (id) => thumbs.resolve(id),
    clip: (token) => {
      const path = clips.get(token);
      return path ? { path, root: clipsRoot } : null;
    },
    search: async (query, signal) => {
      const r = await searchFor([query], { guide: false, signal });
      return r.ok ? ok(r.value[0] ?? []) : r;
    },
    thumbnail: (url) => thumbs.cache(url),
    previewVideo: (id, durationS) => {
      offered.set(id, durationS);
      return preview(id);
    },
    queueMatched: (urls, quiet = false) => {
      const [first] = urls;
      if (first === undefined) return Promise.resolve(ok(undefined));
      const next = starting.then(() => start(first, urls, {}, true, quiet));
      starting = next.catch(() => undefined);
      return next;
    },
    listEntries: (url, items) => {
      // In the look-ups' line: each is a yt-dlp run against a site.
      const next = lookups.then(() => listEntries(url, items));
      lookups = next.catch(() => undefined);
      return next;
    },
  };
}
