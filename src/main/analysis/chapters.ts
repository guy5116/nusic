// A library file's chapters for the waveform seek bar (phase-7 §7.3, ADR-481): ffprobe lists them
// (ID3v2 CHAP, MP4 chapter tracks and Nero lists, Ogg's CHAPTERxxx comments, Matroska) as JSON,
// in the analyzer utility (ADR-535), which reads only that text. The file passes the analyzer's
// threat-5 check first (`vet`); ffprobe gets the protocol whitelist and the forced demuxer. It
// has no -nostdin: runTool closes its stdin instead.
import { z } from 'zod';
import { CHAPTER_TITLE_MAX, CHAPTERS_MAX, type Chapter } from '../../shared/player';
import { err, ok, type Result } from '../../shared/result';
import { tagText } from '../../shared/sanitize';
import { ENDINGS, runTool } from '../downloads/runner';
import { toolEnv, toolScratch } from '../tools/env';
import { vet, type AnalyzeDeps } from './analyze';

export function chapterArgs(demuxer: string, file: string): string[] {
  return [
    '-v',
    'error',
    '-hide_banner',
    '-protocol_whitelist',
    'file,pipe',
    '-f',
    demuxer,
    '-show_chapters',
    '-of',
    'json',
    file,
  ];
}

/** More JSON than this is not a chapter list ffprobe would print for CHAPTERS_MAX chapters. */
const OUTPUT_MAX = 1024 * 1024;
/** The longest one ffprobe run may take. */
export const CHAPTERS_LIMIT_MS = 30_000;

const ProbeSchema = z.object({
  chapters: z
    .array(
      z.object({
        start_time: z.string().optional(),
        tags: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .optional(),
});

/** ffprobe's `-show_chapters -of json` as chapters: in order, one per start, within the track. */
export function parseChapters(json: string, durationMs: number | null): Chapter[] {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return [];
  }
  const parsed = ProbeSchema.safeParse(data);
  if (!parsed.success) return [];
  const byStart = new Map<number, string>();
  for (const c of parsed.data.chapters ?? []) {
    const ms = Math.round(Number(c.start_time) * 1000);
    if (!Number.isFinite(ms) || ms < 0 || (durationMs !== null && ms >= durationMs)) continue;
    const title = c.tags?.title;
    if (!byStart.has(ms))
      // Tag text: no controls, trimmed, cut by code points, never splitting a character.
      byStart.set(ms, typeof title === 'string' ? tagText(title, CHAPTER_TITLE_MAX) : '');
  }
  return [...byStart]
    .sort(([a], [b]) => a - b)
    .slice(0, CHAPTERS_MAX)
    .map(([ms, title]) => ({ ms, title }));
}

/** The chapters of a library file; an empty list when it has none or ffprobe can't say. */
export async function readChapters(
  target: { path: string; root: string },
  deps: AnalyzeDeps,
  durationMs: number | null,
): Promise<Result<Chapter[]>> {
  const vetted = await vet(target);
  if (!vetted.ok) return vetted;
  const ffprobe = await deps.tools.resolve('ffprobe');
  if (!ffprobe.ok) return ffprobe;
  const { real, demuxer } = vetted.value;
  const ac = new AbortController();
  const out: string[] = [];
  let size = 0;
  const scratch = await toolScratch(deps.userData);
  const run = runTool(ffprobe.value, chapterArgs(demuxer, real), {
    cwd: scratch,
    env: toolEnv({ userData: deps.userData, tmpDir: scratch, toolDirs: [] }),
    signal: ac.signal,
    totalMs: CHAPTERS_LIMIT_MS,
    onLine: (line, stream) => {
      if (stream !== 'out') return;
      size += line.length + 1;
      if (size > OUTPUT_MAX) ac.abort();
      else out.push(line);
    },
  });
  if (run.pid !== undefined) deps.spawned?.(run.pid);
  const { code, ending } = await run.done;
  if (ending !== 'exit') return { ok: false, error: ENDINGS[ending] };
  if (code !== 0) return err('ANALYSIS_FAILED', 'error.analysis.failed');
  return ok(parseChapters(out.join('\n'), durationMs));
}
