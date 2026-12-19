// The persisted download queue (phase-2 §2.3, data-model.md §Downloads). Main is the only
// writer; each state change is one small UPDATE by primary key, and anything that touches many
// jobs (enqueue, retry all, startup recovery, pruning) is one transaction. Progress ticks stay
// in memory (service.ts) and are not written.
import { randomBytes } from 'node:crypto';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import {
  DOWNLOAD_FORMATS,
  fixesFor,
  JOB_STATUSES,
  LOG_KEPT,
  MP3_QUALITIES,
  type DownloadFormat,
  type Mp3Quality,
  WORK_STAGES,
  type DownloadJob,
  type WorkStage,
} from '../../shared/downloads';

/** A job as main keeps it: the UI's view plus what only the pipeline and scheduler read. */
export interface JobRecord extends DownloadJob {
  /** The last working stage reached; where a failed job stopped. */
  stage: WorkStage | null;
  /** A retry after a transient failure waits until then (epoch ms). */
  nextAttemptAt: number;
  /** The user chose "Download anyway": the duplicate, length and size questions are answered. */
  confirmed: boolean;
  /** What it is saved as, fixed when it was queued (ADR-121). */
  format: DownloadFormat;
  mp3Quality: Mp3Quality;
  /** The rest of the import's options (phase-2 §2.5), also fixed when it was queued. */
  choices: JobChoices;
}

export interface JobChoices {
  /** The managed folder it is filed in; null or a removed one means the first (ADR-133). */
  rootId: number | null;
  /** A naming template for this import; null means the library's two (naming.md §1). */
  template: string | null;
  splitChapters: boolean;
  musicbrainz: boolean;
  sponsorblock: boolean;
  /** Each finished track is appended to this playlist. */
  playlistId: number | null;
  /** The playlist or album link it came from: its tracks share one MusicBrainz release. */
  group: string | null;
}

export const NO_CHOICES: JobChoices = {
  rootId: null,
  template: null,
  splitChapters: false,
  musicbrainz: false,
  sponsorblock: false,
  playlistId: null,
  group: null,
};

/** Finished jobs kept for the history; older ones go at launch. */
export const HISTORY_KEPT = 1000;

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** A ULID (data-model.md: jobs use ULID text IDs): 48-bit time, then 80 random bits. */
export function ulid(now = Date.now()): string {
  let time = '';
  for (let t = now, i = 0; i < 10; i++, t = Math.floor(t / 32))
    time = (CROCKFORD[t % 32] ?? '') + time;
  const rand = [...randomBytes(16)].map((b) => CROCKFORD[b % 32]).join('');
  return time + rand;
}
/** A job ID as `ulid` makes it; each names a staging folder, so nothing else may (ADR-570). */
export const isUlid = (v: unknown): boolean =>
  typeof v === 'string' && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(v);

interface Row {
  id: string;
  url: string;
  source_kind: string;
  status: string;
  stage: string | null;
  progress: number | null;
  speed_bps: number | null;
  eta_s: number | null;
  attempts: number;
  next_attempt_at: number;
  error_code: string | null;
  error_key: string | null;
  error_detail: string | null;
  options_json: string;
  result_track_ids_json: string;
  created_at: number;
  updated_at: number;
  position: number;
  title: string | null;
  artist: string | null;
}

// Jobs queued before 2.4 have no format: they were MP3 V0. Before 2.5, no other choices.
const id = z.number().int().positive().nullable().catch(null).default(null);
const flag = z.boolean().catch(false).default(false);
const OptionsSchema = z.object({
  confirmed: z.boolean().optional(),
  format: z.enum(DOWNLOAD_FORMATS).catch('mp3').default('mp3'),
  mp3Quality: z.enum(MP3_QUALITIES).catch('v0').default('v0'),
  rootId: id,
  template: z.string().max(500).nullable().catch(null).default(null),
  splitChapters: flag,
  musicbrainz: flag,
  sponsorblock: flag,
  playlistId: id,
  group: z.string().max(4096).nullable().catch(null).default(null),
});
const NO_OPTIONS = { format: 'mp3', mp3Quality: 'v0', choices: NO_CHOICES } as const;
const TrackIdsSchema = z.array(z.number().int().positive());
/** What a job's run left for "Details" and the debug report: its log, and what it ran. */
export interface JobLog {
  lines: string[];
  /** Each tool run as `[tool, ...args]`, redacted. */
  commands: string[][];
}
const COMMANDS_KEPT = 10;
// `log_tail` held the lines alone before 2.7.
const LogSchema = z.union([
  z.array(z.string()).transform((lines): JobLog => ({ lines, commands: [] })),
  z.object({ lines: z.array(z.string()), commands: z.array(z.array(z.string())) }),
]);
const StatusSchema = z.enum(JOB_STATUSES);
const StageSchema = z.enum(WORK_STAGES);

const json = <T>(schema: z.ZodType<T>, text: string | null, fallback: T): T => {
  try {
    const parsed = schema.safeParse(JSON.parse(text ?? 'null'));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
};

function options(text: string): Pick<JobRecord, 'confirmed' | 'format' | 'mp3Quality' | 'choices'> {
  const parsed = json(OptionsSchema, text, null);
  if (!parsed) return { confirmed: false, ...NO_OPTIONS };
  const { confirmed, format, mp3Quality, ...choices } = parsed;
  return { confirmed: confirmed === true, format, mp3Quality, choices };
}

function fromRow(r: Row): JobRecord {
  const stage = StageSchema.safeParse(r.stage);
  return {
    id: r.id,
    url: r.url,
    source: r.source_kind,
    // A status this build doesn't know (a newer app wrote it) reads as failed, never as running.
    status: StatusSchema.safeParse(r.status).data ?? 'failed',
    position: r.position,
    progress: r.progress,
    speedBps: r.speed_bps,
    etaS: r.eta_s,
    attempts: r.attempts,
    title: r.title,
    artist: r.artist,
    trackId: json(TrackIdsSchema, r.result_track_ids_json, [])[0] ?? null,
    error:
      r.error_code && r.error_key
        ? {
            code: r.error_code,
            messageKey: r.error_key,
            ...(r.error_detail ? { detail: r.error_detail } : {}),
          }
        : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    stage: stage.success ? stage.data : null,
    nextAttemptAt: r.next_attempt_at,
    ...options(r.options_json),
  };
}

/** The UI's view of a job: nothing internal crosses IPC. */
export function forUi(j: JobRecord): DownloadJob {
  const {
    stage: _s,
    nextAttemptAt: _n,
    confirmed: _c,
    format: _f,
    mp3Quality: _q,
    choices: _o,
    ...ui
  } = j;
  return ui;
}

const params = (j: JobRecord) => ({
  id: j.id,
  url: j.url,
  source_kind: j.source,
  status: j.status,
  stage: j.stage,
  progress: j.progress,
  speed_bps: j.speedBps,
  eta_s: j.etaS,
  attempts: j.attempts,
  next_attempt_at: j.nextAttemptAt,
  error_code: j.error?.code ?? null,
  error_key: j.error?.messageKey ?? null,
  error_detail: j.error?.detail ?? null,
  options_json: JSON.stringify({
    ...(j.confirmed ? { confirmed: true } : {}),
    format: j.format,
    mp3Quality: j.mp3Quality,
    ...j.choices,
  }),
  result_track_ids_json: JSON.stringify(j.trackId === null ? [] : [j.trackId]),
  created_at: j.createdAt,
  updated_at: j.updatedAt,
  position: j.position,
  title: j.title,
  artist: j.artist,
});

const COLUMNS = `id, url, source_kind, status, stage, progress, speed_bps, eta_s, attempts,
  next_attempt_at, error_code, error_key, error_detail, options_json, result_track_ids_json,
  created_at, updated_at, position, title, artist`;

export interface Queued {
  id: string;
  source: string;
  nextAttemptAt: number;
  position: number;
}

export type JobPatch = Partial<Omit<JobRecord, 'id' | 'url' | 'source' | 'createdAt'>>;

export class JobStore {
  private readonly q;

  constructor(
    private readonly sqlite: Database.Database,
    private readonly now: () => number = Date.now,
  ) {
    const p = (s: string) => sqlite.prepare(s);
    this.q = {
      insert: p(`INSERT INTO download_jobs (${COLUMNS}) VALUES (@id, @url, @source_kind, @status,
        @stage, @progress, @speed_bps, @eta_s, @attempts, @next_attempt_at, @error_code,
        @error_key, @error_detail, @options_json, @result_track_ids_json, @created_at,
        @updated_at, @position, @title, @artist)`),
      update: p(`UPDATE download_jobs SET status = @status, stage = @stage, progress = @progress,
        speed_bps = @speed_bps, eta_s = @eta_s, attempts = @attempts,
        next_attempt_at = @next_attempt_at, error_code = @error_code, error_key = @error_key,
        error_detail = @error_detail, options_json = @options_json,
        result_track_ids_json = @result_track_ids_json, updated_at = @updated_at,
        position = @position, title = @title, artist = @artist WHERE id = @id`),
      get: p(`SELECT ${COLUMNS} FROM download_jobs WHERE id = ?`),
      all: p(`SELECT ${COLUMNS} FROM download_jobs ORDER BY position`),
      queued: p(`SELECT id, source_kind, next_attempt_at, position FROM download_jobs
        WHERE status = 'queued' ORDER BY position`),
      ofStatus: p(`SELECT ${COLUMNS} FROM download_jobs WHERE status = ? ORDER BY position`),
      last: p('SELECT MAX(position) AS p FROM download_jobs'),
      log: p('SELECT log_tail FROM download_jobs WHERE id = ?'),
      setLog: p('UPDATE download_jobs SET log_tail = ? WHERE id = ?'),
      prune: p(`DELETE FROM download_jobs WHERE status IN
        ('done', 'failed', 'canceled', 'skipped_duplicate', 'needs_review') AND id NOT IN
        (SELECT id FROM download_jobs WHERE status IN
          ('done', 'failed', 'canceled', 'skipped_duplicate', 'needs_review')
         ORDER BY updated_at DESC LIMIT ?)`),
    };
  }

  private nextPosition(): number {
    return ((this.q.last.get() as { p: number | null }).p ?? 0) + 1;
  }

  /** Queues new jobs at the end, in one transaction. */
  add(
    items: readonly (Pick<JobRecord, 'url' | 'source'> &
      Partial<Pick<JobRecord, 'format' | 'mp3Quality' | 'choices'>>)[],
  ): JobRecord[] {
    return this.sqlite.transaction(() => {
      let position = this.nextPosition();
      return items.map(({ url, source, ...o }) => {
        const at = this.now();
        const job: JobRecord = {
          id: ulid(at),
          url,
          source,
          status: 'queued',
          position: position++,
          progress: null,
          speedBps: null,
          etaS: null,
          attempts: 0,
          title: null,
          artist: null,
          trackId: null,
          error: null,
          createdAt: at,
          updatedAt: at,
          stage: null,
          nextAttemptAt: 0,
          confirmed: false,
          ...NO_OPTIONS,
          ...o,
        };
        this.q.insert.run(params(job));
        return job;
      });
    })();
  }

  get(id: string): JobRecord | undefined {
    const r = this.q.get.get(id) as Row | undefined;
    return r && fromRow(r);
  }

  all(): JobRecord[] {
    return (this.q.all.all() as Row[]).map(fromRow);
  }

  /** What the scheduler looks at: queued jobs in queue order. */
  queued(): Queued[] {
    return (
      this.q.queued.all() as {
        id: string;
        source_kind: string;
        next_attempt_at: number;
        position: number;
      }[]
    ).map((r) => ({
      id: r.id,
      source: r.source_kind,
      nextAttemptAt: r.next_attempt_at,
      position: r.position,
    }));
  }

  /** Writes a change to one job and returns it; undefined if it is gone. */
  set(id: string, patch: JobPatch): JobRecord | undefined {
    const job = this.get(id);
    if (!job) return undefined;
    const next: JobRecord = { ...job, ...patch, updatedAt: this.now() };
    this.q.update.run(params(next));
    return next;
  }

  /**
   * Back to the queue: in its old place (`keep`: an interruption, a backoff or a retry delay,
   * so it still goes before what was queued after it) or at the end (the user's retry).
   */
  requeue(id: string, o: { keep: boolean; patch?: JobPatch }): JobRecord | undefined {
    const job = this.get(id);
    if (!job) return undefined;
    return this.set(id, {
      progress: null,
      speedBps: null,
      etaS: null,
      ...o.patch,
      status: 'queued',
      position: o.keep ? job.position : this.nextPosition(),
    });
  }

  /**
   * Every failed job back to the queue, in one transaction; not one that retrying can't help
   * (unavailable, blocked, members only: `skip`, ADR-145), nor one that fails the same way until
   * the user raises its size limit (`raiseLimit`): either would only spend the budget.
   */
  retryFailed(): JobRecord[] {
    return this.sqlite
      .transaction(() =>
        (this.q.ofStatus.all('failed') as Row[])
          .filter(
            (r) => !fixesFor(r.error_code ?? '').some((f) => f === 'skip' || f === 'raiseLimit'),
          )
          .map((r) =>
            this.requeue(r.id, {
              keep: false,
              patch: { attempts: 0, nextAttemptAt: 0, error: null, stage: null },
            }),
          ),
      )()
      .filter((j): j is JobRecord => j !== undefined);
  }

  /** Moves a queued job just before another queued job, or to the end when `before` is null. */
  move(id: string, before: string | null): JobRecord | undefined {
    if (this.get(id)?.status !== 'queued' || before === id) return undefined;
    if (before === null) return this.set(id, { position: this.nextPosition() });
    const rest = this.queued().filter((q) => q.id !== id);
    const at = rest.findIndex((q) => q.id === before);
    const target = rest[at];
    if (!target) return undefined;
    const prev = rest[at - 1];
    if (prev && target.position - prev.position < 1e-6) {
      // Neighbors too close to split: renumber the queue, as playlists do (data-model.md).
      this.sqlite.transaction(() => {
        rest.forEach((q, i) => this.set(q.id, { position: i + 1 }));
      })();
      return this.move(id, before);
    }
    return this.set(id, {
      position: prev ? (prev.position + target.position) / 2 : target.position - 1,
    });
  }

  /**
   * At launch, before anything runs: a job caught working before filing goes back to the queue
   * where it was, to restart with a fresh staging folder; one caught filing or indexing may
   * already be in the library, so it fails and says so. Then the oldest history goes.
   */
  recover(): number {
    return this.sqlite.transaction(() => {
      let changed = 0;
      for (const status of WORK_STAGES)
        for (const r of this.q.ofStatus.all(status) as Row[]) {
          changed++;
          const late = status === 'filing' || status === 'indexing';
          this.set(
            r.id,
            late
              ? {
                  status: 'failed',
                  progress: null,
                  error: { code: 'INTERRUPTED', messageKey: 'error.download.interrupted' },
                }
              : { status: 'queued', progress: null, speedBps: null, etaS: null },
          );
        }
      this.q.prune.run(HISTORY_KEPT);
      return changed;
    })();
  }

  /** The job's last log lines and the tool commands its last run gave, redacted (ADR-148). */
  log(id: string): JobLog {
    const r = this.q.log.get(id) as { log_tail: string | null } | undefined;
    return json(LogSchema, r?.log_tail ?? null, { lines: [], commands: [] });
  }

  setLog(id: string, log: JobLog): void {
    const kept = {
      lines: log.lines.slice(-LOG_KEPT),
      commands: log.commands.slice(-COMMANDS_KEPT),
    };
    this.q.setLog.run(JSON.stringify(kept), id);
  }
}
