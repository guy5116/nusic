// The Doctor's two ffmpeg runs (phase-4 §4.8), each on a file the analyzer's threat-5 check
// passed (`vet`: real path inside its root, magic bytes, forced demuxer): the seek-header remux
// (ADR-293) and a suspected transcode's spectrogram (ADR-292). Main reads neither output; the
// prober reads the remux, and the UI shows the picture.
import { tmpdir } from 'node:os';
import { basename, dirname } from 'node:path';
import { err, type Result, ok } from '../../shared/result';
import { vet, type AnalyzeDeps } from '../analysis/analyze';
import { ENDINGS, logLine, runTool } from '../downloads/runner';
import { toolEnv } from '../tools/env';

const head = (demuxer: string, file: string): string[] => [
  '-nostdin',
  '-hide_banner',
  '-loglevel',
  'error',
  '-protocol_whitelist',
  'file,pipe',
  '-f',
  demuxer,
  '-i',
  file,
];

/** The first audio stream copied, untouched, into a bare MP3: ffmpeg writes a Xing or Info frame first. */
export function remuxArgs(file: string, out: string): string[] {
  return [
    ...head('mp3', file),
    '-map',
    '0:a:0',
    '-c:a',
    'copy',
    '-map_metadata',
    '-1',
    '-id3v2_version',
    '0',
    '-write_id3v1',
    '0',
    '-write_xing',
    '1',
    '-f',
    'mp3',
    out,
  ];
}

/** The spectrogram's size in pixels; the UI draws its frequency axis (no legend: no text in it). */
export const SPECTRUM_SIZE = { width: 800, height: 300 } as const;
/** Seconds of audio it shows, from the middle of the track. */
const SPECTRUM_S = 60;

/** A spectrogram of a minute from the middle, frequency rising linearly to half the sample rate. */
export function spectrumArgs(
  demuxer: string,
  file: string,
  out: string,
  durationMs: number | null,
): string[] {
  const from = Math.max(0, ((durationMs ?? 0) / 1000 - SPECTRUM_S) / 2).toFixed(1);
  const { width, height } = SPECTRUM_SIZE;
  return [
    ...head(demuxer, file),
    '-filter_complex',
    `[0:a:0]atrim=start=${from}:duration=${String(SPECTRUM_S)},` +
      `showspectrumpic=s=${String(width)}x${String(height)}:legend=0:mode=combined:fscale=lin[v]`,
    '-map',
    '[v]',
    '-frames:v',
    '1',
    '-c:v',
    'png',
    '-f',
    'image2',
    out,
  ];
}

/** Runs ffmpeg in the folder of its output, the Doctor's own work folder (security.md §3). */
async function run(
  deps: AnalyzeDeps,
  args: (real: string, demuxer: string) => string[] | null,
  target: { path: string; root: string },
  out: string,
  signal: AbortSignal,
): Promise<Result<object>> {
  const vetted = await vet(target);
  if (!vetted.ok) return vetted;
  const { real, demuxer } = vetted.value;
  const argv = args(real, demuxer);
  if (!argv) return err('ANALYSIS_UNSUPPORTED', 'error.analysis.unsupported');
  const ffmpeg = await deps.tools.resolve('ffmpeg');
  if (!ffmpeg.ok) return ffmpeg;
  const kept: string[] = [];
  const r = runTool(ffmpeg.value, argv, {
    cwd: dirname(out),
    env: toolEnv({ userData: deps.userData, tmpDir: tmpdir(), toolDirs: [] }),
    signal,
    totalMs: 10 * 60_000,
    onLine: (line) => {
      kept.push(line);
      if (kept.length > 5) kept.shift();
    },
  });
  r.arm(2 * 60_000);
  const { code, ending } = await r.done;
  if (ending !== 'exit') return { ok: false, error: ENDINGS[ending] };
  if (code !== 0) {
    for (const l of kept) logLine(basename(ffmpeg.value), l);
    return err('DOCTOR_FFMPEG', 'error.doctor.ffmpeg');
  }
  return ok({});
}

/** Remuxes a library MP3 into `out` (a new file in the Doctor's work folder). */
export function remux(
  deps: AnalyzeDeps,
  target: { path: string; root: string },
  out: string,
  signal: AbortSignal,
): Promise<Result<object>> {
  return run(
    deps,
    (real, demuxer) => (demuxer === 'mp3' ? remuxArgs(real, out) : null),
    target,
    out,
    signal,
  );
}

/** Draws a library file's spectrogram into `out`. */
export function spectrogram(
  deps: AnalyzeDeps,
  target: { path: string; root: string },
  out: string,
  durationMs: number | null,
  signal: AbortSignal,
): Promise<Result<object>> {
  return run(
    deps,
    (real, demuxer) => spectrumArgs(demuxer, real, out, durationMs),
    target,
    out,
    signal,
  );
}
