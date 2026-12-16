// Download jobs as the UI sees them (phase-2 §2.3): the persisted state machine
// queued → resolving → downloading → postprocessing → tagging → filing → indexing → done, and the
// terminal states failed, canceled, skipped_duplicate and needs_review.
import { z } from 'zod';
import { AppErrorSchema } from './result';

/** The most downloads at once, per site and across all sites (phase-2 §2.3). */
export const MAX_CONCURRENCY = 4;
/** What a download is saved as (phase-2 §2.4): MP3, or the best stream without re-encoding. */
export const DOWNLOAD_FORMATS = ['mp3', 'original'] as const;
export type DownloadFormat = (typeof DOWNLOAD_FORMATS)[number];
/** LAME VBR V0 and V2, or CBR 320 kbps. */
export const MP3_QUALITIES = ['v0', 'v2', '320'] as const;
export type Mp3Quality = (typeof MP3_QUALITIES)[number];

/** Log lines kept per job for the history's excerpt. */
export const LOG_KEPT = 20;

/** The stages a job works through, in order. */
export const WORK_STAGES = [
  'resolving',
  'downloading',
  'postprocessing',
  'tagging',
  'filing',
  'indexing',
] as const;
export type WorkStage = (typeof WORK_STAGES)[number];

export const TERMINAL = [
  'done',
  'failed',
  'canceled',
  'skipped_duplicate',
  'needs_review',
] as const;
export const JOB_STATUSES = ['queued', ...WORK_STAGES, ...TERMINAL] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const DownloadJobSchema = z.object({
  id: z.string().max(100),
  /** The screened URL, shown as text. */
  url: z.string().max(4096),
  /** The known site it belongs to (`youtube`, `soundcloud`, …). */
  source: z.string().max(50),
  status: z.enum(JOB_STATUSES),
  /** Queue order: lower goes first. */
  position: z.number(),
  /** 0..1 while downloading, when the size is known. */
  progress: z.number().min(0).max(1).nullable(),
  /** Bytes per second and seconds left, while downloading, when yt-dlp knows them. */
  speedBps: z.number().nonnegative().nullable(),
  etaS: z.number().nonnegative().nullable(),
  attempts: z.number().int().nonnegative(),
  title: z.string().nullable(),
  artist: z.string().nullable(),
  trackId: z.number().int().positive().nullable(),
  error: AppErrorSchema.nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type DownloadJob = z.infer<typeof DownloadJobSchema>;

/** Per site: what is waiting, and why it waits (the Downloads view's pacing line). */
export const SourcePacingSchema = z.object({
  /** The rate-budget bucket: YouTube and YouTube Music share `youtube`. */
  bucket: z.string().max(50),
  queued: z.number().int().nonnegative(),
  running: z.number().int().nonnegative(),
  /** Seconds until the queued jobs of this site are likely done, budget and pacing included. */
  etaS: z.number().nonnegative(),
  /** Set while the site asked to slow down (bot check, HTTP 429): epoch ms it resumes. */
  resumeAt: z.number().int().nullable(),
});
export const QueueStateSchema = z.object({
  paused: z.boolean(),
  offline: z.boolean(),
  /** Requests per site per hour (the `downloads.hourlyLimit` setting). */
  hourly: z.number().int().positive(),
  sources: z.array(SourcePacingSchema).max(20),
});
export type QueueState = z.infer<typeof QueueStateSchema>;

export const isTerminal = (s: JobStatus): boolean => (TERMINAL as readonly string[]).includes(s);
export const isWorking = (s: JobStatus): boolean => (WORK_STAGES as readonly string[]).includes(s);
/** Queued, or working short of filing: from filing on, the file is going into the library. */
export const canCancel = (s: JobStatus): boolean =>
  s === 'queued' ||
  s === 'needs_review' ||
  s === 'resolving' ||
  s === 'downloading' ||
  s === 'postprocessing' ||
  s === 'tagging';
export const canRetry = (s: JobStatus): boolean =>
  s === 'failed' || s === 'canceled' || s === 'needs_review' || s === 'skipped_duplicate';

/** Failures a newer yt-dlp may fix (ytdlp-runner.md §6): only these offer an update. */
export const UPDATE_HELPS: ReadonlySet<string> = new Set([
  'JS_RUNTIME',
  'PO_TOKEN',
  'HTTP_403',
  'NO_FORMAT',
  'YT_BOT_CHECK',
  'DOWNLOAD_FAILED',
  'NOTHING_DOWNLOADED',
]);
