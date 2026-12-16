// A download as the UI sees it (phase-2 §2.2). The stages are 2.3's state machine minus the
// queue; 2.3 persists jobs and adds `queued` and the other terminal states.
import { z } from 'zod';
import { AppErrorSchema } from './result';

export const DOWNLOAD_STAGES = [
  'resolving',
  'downloading',
  'postprocessing',
  'tagging',
  'filing',
  'indexing',
  'done',
  'failed',
  'canceled',
] as const;
export type DownloadStage = (typeof DOWNLOAD_STAGES)[number];

export const DownloadJobSchema = z.object({
  id: z.string().max(100),
  /** The screened URL, shown as text. */
  url: z.string().max(4096),
  /** The known site it belongs to (`youtube`, `soundcloud`, …). */
  source: z.string().max(50),
  stage: z.enum(DOWNLOAD_STAGES),
  /** 0..1 while downloading, when the size is known. */
  progress: z.number().min(0).max(1).nullable(),
  title: z.string().nullable(),
  artist: z.string().nullable(),
  trackId: z.number().int().positive().nullable(),
  error: AppErrorSchema.nullable(),
});
export type DownloadJob = z.infer<typeof DownloadJobSchema>;

export const isFinished = (s: DownloadStage): boolean =>
  s === 'done' || s === 'failed' || s === 'canceled';
/** From filing on, the file is going into the library, and a cancel no longer applies. */
export const canCancel = (s: DownloadStage): boolean =>
  s === 'resolving' || s === 'downloading' || s === 'postprocessing' || s === 'tagging';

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
