// One URL to a playable file (phase-2 §2.2): screen → resolve → download → tag → file → index.
// One download at a time, kept in memory; 2.3's persisted jobs, queue and rate budget replace
// this (ADR-102). Nothing touches the library before the filing step's atomic move, and the
// job's staging folder is removed whatever happens. Electron specifics (the native dialog, the
// IPC event, navigation) are injected by src/main/index.ts.
import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type Database from 'better-sqlite3';
import { canCancel, isFinished, type DownloadJob } from '../../shared/downloads';
import { t } from '../../shared/i18n';
import type { EventPayload } from '../../shared/ipc/contract';
import { err, ok, type AppError, type Result } from '../../shared/result';
import type { SettingId, SettingValue } from '../../shared/settings';
import { TOOL_NAMES } from '../../shared/tools';
import { onMainCommand } from '../commands/dispatcher';
import type { Library } from '../library/service';
import { screenImportUrl, screenUrl, type Lookup } from '../net/screen';
import type { NetLogRow } from '../net/client';
import type { Source } from '../net/services';
import type { ToolBinary } from '../tools/discover';
import { toolEnv } from '../tools/env';
import type { ToolManager } from '../tools/manager';
import { logger } from '../util/logger';
import { tagText } from '../util/sanitize';
import { fileInto } from './filing';
import { downloadUrl, resolveUrl, tagMp3, TIMEOUTS, type Timeouts } from './runner';
import { downloadArgs, isLive, isPlaylist, resolveArgs, trackMeta } from './ytdlp';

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
  /** Network Activity: one row per yt-dlp run, which the HTTP client never sees. */
  record: (row: NetLogRow) => void;
  /** A native dialog (security.md §7); true when the user chose `yes`. */
  ask: (o: { message: string; detail: string; yes: string }) => Promise<boolean>;
  notify: (n: EventPayload<'app.notice'>) => void;
  publish: (job: DownloadJob) => void;
  /** Opens a view in the UI (Download tools, Library folders). */
  nav: (view: string) => void;
  /**
   * Links that arrived from outside (deep link, command line). A theme can restyle the import
   * sheet, so downloading one of these first asks in a native dialog (security.md §7).
   */
  outside: Set<string>;
  lookup?: Lookup;
  timeouts?: Timeouts;
}

interface Tools {
  ytdlp: string;
  ffmpeg: string;
  version: string | null;
  deno: string | null;
}

const fail = (code: string, messageKey: string): AppError => ({ code, messageKey });
const CANCELED = fail('CANCELED', 'error.download.canceled');
const OFFLINE = 'offline'; // the abort reason when offline mode turns on mid-download
const errno = (e: unknown): string | undefined => (e as NodeJS.ErrnoException | null)?.code;

/** The one MP3 yt-dlp left in staging, if it really starts like one (security.md threat 5). */
async function stagedMp3(staging: string): Promise<string | null> {
  const mp3s = (await readdir(staging, { withFileTypes: true })).filter(
    (e) => e.isFile() && e.name.endsWith('.mp3'),
  );
  const [only] = mp3s;
  if (mp3s.length !== 1 || !only) return null;
  const path = join(staging, only.name);
  const fh = await open(path, 'r');
  try {
    const { buffer, bytesRead } = await fh.read(Buffer.alloc(3), 0, 3, 0);
    const id3 = buffer.toString('latin1') === 'ID3';
    const frameSync = buffer[0] === 0xff && ((buffer[1] ?? 0) & 0xe0) === 0xe0;
    return bytesRead === 3 && (id3 || frameSync) ? path : null;
  } finally {
    await fh.close();
  }
}

export function createDownloads(deps: DownloadsDeps): { stop(): void; offline(): void } {
  const { settings, userData } = deps;
  const stagingRoot = join(userData, 'staging');
  const timeouts = deps.timeouts ?? TIMEOUTS;
  // Nothing survives a restart in 2.2, so every staging folder left at launch is dead.
  const cleaned = rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
  let current: { job: DownloadJob; abort: AbortController } | null = null;
  let starting = false;

  const update = (c: { job: DownloadJob }, patch: Partial<DownloadJob>): void => {
    c.job = { ...c.job, ...patch };
    deps.publish(c.job);
  };

  /** Each binary the download needs, verified; a missing one sends the user to Download tools. */
  async function findTools(youtube: boolean): Promise<Result<Tools>> {
    const need: ToolBinary[] = [
      'yt-dlp',
      'ffmpeg',
      'ffprobe',
      ...(youtube ? ['deno' as const] : []),
    ];
    await deps.toolsReady;
    const found = new Map<ToolBinary, string>();
    const toTools = (binary: ToolBinary, missing: boolean): void => {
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

  /** The checks that must pass before anything runs. Declining the notice is not an error. */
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
    const tools = await findTools(source === 'youtube' || source === 'youtube-music');
    if (!tools.ok) return tools;
    const root = deps.library.managedRoot();
    if (!root) {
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
    const job: DownloadJob = {
      id: randomUUID(),
      url: checked.value.href,
      source,
      stage: 'resolving',
      progress: null,
      title: null,
      artist: null,
      trackId: null,
      error: null,
    };
    const c = { job, abort: new AbortController() };
    current = c;
    deps.publish(c.job);
    void run(c, source, tools.value, root);
    return ok(undefined);
  }

  async function run(
    c: { job: DownloadJob; abort: AbortController },
    source: Source,
    tools: Tools,
    root: { id: number; path: string },
  ): Promise<void> {
    const { signal } = c.abort;
    const url = c.job.url;
    // yt-dlp's own requests bypass the HTTP client; each run is one row with its site's host.
    const host = new URL(url).hostname;
    const logRun = (): void => {
      deps.record({
        at: Date.now(),
        host,
        purpose: 'yt-dlp',
        bytesOut: 0,
        bytesIn: 0,
        status: null,
      });
    };
    const staging = join(stagingRoot, c.job.id);
    const tmp = join(staging, '.tmp');
    const finish = (e: AppError): void => {
      const offline = signal.reason === OFFLINE;
      const canceled = !offline && (signal.aborted || e.code === 'CANCELED');
      const error = offline ? fail('NET_OFFLINE', 'error.net.offline') : e;
      update(c, {
        stage: canceled ? 'canceled' : 'failed',
        progress: null,
        error: canceled ? null : error,
      });
      if (!canceled) log.warn('download failed', error.code);
    };
    let filed = false;
    try {
      await cleaned;
      await mkdir(tmp, { recursive: true });
      const ctx = { cwd: staging, env: toolEnv({ userData, tmpDir: tmp, toolDirs: [] }), signal };
      const o = {
        deno: tools.deno,
        cacheDir: join(userData, 'cache', 'yt-dlp'),
        ffmpegDir: dirname(tools.ffmpeg),
        staging,
        tmp,
      };

      logRun();
      const resolved = await resolveUrl(tools.ytdlp, resolveArgs(o, url), ctx, timeouts);
      if (!resolved.ok) {
        finish(resolved.error);
        return;
      }
      if (isPlaylist(resolved.value)) {
        finish(fail('PLAYLIST', 'error.download.playlist'));
        return;
      }
      if (isLive(resolved.value)) {
        finish(fail('LIVE', 'error.download.live'));
        return;
      }
      const { track, title } = resolved.value;
      update(c, { stage: 'downloading', title: tagText(track ?? title ?? '') || null });

      logRun();
      const done = await downloadUrl(
        tools.ytdlp,
        downloadArgs(o, url),
        {
          ...ctx,
          durationS: resolved.value.duration ?? null,
          onStage: (stage, progress) => {
            if (stage !== c.job.stage || progress !== c.job.progress)
              update(c, { stage, progress });
          },
        },
        timeouts,
      );
      if (!done.ok) {
        finish(done.error);
        return;
      }

      update(c, { stage: 'tagging', progress: null });
      const staged = await stagedMp3(staging);
      if (!staged) {
        finish(fail('NOTHING_DOWNLOADED', 'error.download.nothing'));
        return;
      }
      const meta = trackMeta(done.value);
      const tagged = join(tmp, 'tagged.mp3');
      const tag = await tagMp3(tools.ffmpeg, staged, tagged, meta, ctx);
      if (!tag.ok) {
        finish(tag.error);
        return;
      }
      if (signal.aborted) {
        finish(CANCELED);
        return;
      }

      // From here on the file goes into the library; a cancel no longer applies.
      update(c, { stage: 'filing', title: meta.title, artist: meta.artist || null });
      const into = await fileInto(root.path, [meta.artist, 'Singles'], meta.title, 'mp3', tagged);
      if (!into.ok) {
        finish(into.error);
        return;
      }
      filed = true;

      update(c, { stage: 'indexing' });
      const trackId = await deps.library.index(root.id, into.value.rel);
      if (trackId === null) {
        finish(fail('INDEX_FAILED', 'error.download.index'));
        return;
      }
      deps.sqlite
        .prepare(
          `INSERT OR IGNORE INTO track_sources
           (track_id, kind, source_id, url, tool_version, downloaded_at) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          trackId,
          source === 'youtube-music' ? 'youtube' : source, // one ID space (2.3's duplicate guard)
          done.value.id,
          done.value.webpage_url ?? url,
          tools.version,
          Date.now(),
        );
      update(c, { stage: 'done', trackId });
      log.info('downloaded and filed a track', source);
    } catch (e) {
      log.error('download failed', e);
      // Once filed, the file is in the library whatever failed next: say so.
      finish(
        filed
          ? fail('INDEX_FAILED', 'error.download.index')
          : errno(e) === 'ENOSPC'
            ? fail('DISK_FULL', 'error.download.diskFull')
            : fail('INTERNAL', 'error.internal'),
      );
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  onMainCommand('downloads.start', async ({ url }) => {
    if (starting || (current && !isFinished(current.job.stage)))
      return err('DOWNLOAD_BUSY', 'error.download.busy');
    starting = true;
    try {
      return await start(url);
    } finally {
      starting = false;
    }
  });
  onMainCommand('downloads.cancel', ({ id }) => {
    if (current?.job.id !== id || !canCancel(current.job.stage))
      return err('DOWNLOAD_NOT_CANCELABLE', 'error.download.notCancelable');
    current.abort.abort();
    return ok(undefined);
  });

  return {
    /** At quit: a running download is killed with its process tree. */
    stop() {
      current?.abort.abort();
    },
    /** Offline mode turned on: a download still contacting its site stops (security.md §4). */
    offline() {
      const stage = current?.job.stage;
      if (stage === 'resolving' || stage === 'downloading') current?.abort.abort(OFFLINE);
    },
  };
}
