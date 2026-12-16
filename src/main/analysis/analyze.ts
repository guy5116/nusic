// One ffmpeg pass per track (phase-4 §4.2, ADR-230): ebur128 measures integrated loudness and
// true peak, silencedetect logs the silent stretches, and astats prints each 100 ms block's peak
// (the waveform) to stdout, all in one decode. Main reads only ffmpeg's text; ffmpeg parses the
// file in its own process, started through the downloads runner (security.md §3).
//
// security.md threat 5: the file's real path must be inside its library root and its first bytes
// must look like the format its extension names, so a playlist posing as audio is refused before
// ffmpeg runs. ffmpeg then gets -nostdin, -protocol_whitelist and that demuxer, so it could not
// follow one anyway.
import { open, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname } from 'node:path';
import { err, ok, type Result } from '../../shared/result';
import { extensionOf } from '../../shared/scanner-protocol';
import { ENDINGS, logLine, runTool } from '../downloads/runner';
import { toolEnv } from '../tools/env';
import type { ToolManager } from '../tools/manager';
import { isInside } from '../util/paths';

/** Quieter than this is silence; shorter stretches don't count (ADR-232). */
export const SILENCE_DB = -60;
export const SILENCE_MIN_S = 0.2;
/** `waveforms.version`: one byte per 100 ms, the linear sample peak × 255 (ADR-235). */
export const PEAKS_VERSION = 1;
/** ebur128 reports a gated-out (silent) programme as −70 LUFS: no loudness to normalize. */
const SILENT_LUFS = -70;

export interface Analysis {
  /** LUFS; null when the track is silent. */
  lufs: number | null;
  /** dBTP; null when the track is silent. */
  truePeak: number | null;
  silenceStartMs: number;
  silenceEndMs: number | null;
  peaks: Uint8Array;
}

const at = (head: Buffer, text: string, offset = 0): boolean =>
  head.subarray(offset, offset + text.length).toString('latin1') === text;
const id3 = (h: Buffer): boolean => at(h, 'ID3');
const ogg = { demuxer: 'ogg', magic: (h: Buffer) => at(h, 'OggS') };

/** By extension (scanner-protocol's SUPPORTED_EXT): the demuxer ffmpeg must use, and its magic. */
export const DEMUXERS: Readonly<
  Record<string, { demuxer: string; magic: (h: Buffer) => boolean }>
> = {
  '.mp3': {
    demuxer: 'mp3',
    magic: (h) => id3(h) || (h[0] === 0xff && ((h[1] ?? 0) & 0xe0) === 0xe0),
  },
  '.m4a': { demuxer: 'mov', magic: (h) => at(h, 'ftyp', 4) },
  // ADTS: a 12-bit sync word, then layer 00.
  '.aac': {
    demuxer: 'aac',
    magic: (h) => id3(h) || (h[0] === 0xff && ((h[1] ?? 0) & 0xf6) === 0xf0),
  },
  '.ogg': ogg,
  '.oga': ogg,
  '.opus': ogg,
  '.flac': { demuxer: 'flac', magic: (h) => at(h, 'fLaC') || id3(h) },
  '.wav': { demuxer: 'wav', magic: (h) => (at(h, 'RIFF') || at(h, 'RF64')) && at(h, 'WAVE', 8) },
};

/**
 * The whole ffmpeg command line for one file (tests check the threat-5 flags). The per-block
 * peaks go to stdout, which ffmpeg buffers: logging them would cost main one pipe read per line
 * (ADR-234).
 */
export function analysisArgs(demuxer: string, file: string, sampleRate: number | null): string[] {
  const block = Math.max(1, Math.round((sampleRate ?? 44_100) / 10));
  return [
    '-nostdin',
    '-hide_banner',
    '-nostats',
    '-loglevel',
    'info',
    '-protocol_whitelist',
    'file,pipe',
    '-f',
    demuxer,
    '-i',
    file,
    '-map',
    '0:a:0', // never the cover art stream: no image is decoded
    '-af',
    [
      'ebur128=peak=true:dualmono=true:framelog=verbose',
      `silencedetect=n=${String(SILENCE_DB)}dB:d=${String(SILENCE_MIN_S)}`,
      `asetnsamples=n=${String(block)}:p=0`,
      'astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=Peak_level',
      `ametadata=mode=print:key=${PEAK_KEY}:file=-`,
    ].join(','),
    '-f',
    'null',
    '-',
  ];
}

const PEAK_KEY = 'lavfi.astats.Overall.Peak_level';

const num = (s: string | undefined): number => {
  if (s === undefined) return NaN;
  if (/^-inf$/i.test(s)) return -Infinity;
  return Number(s);
};

/**
 * Reads ffmpeg's output one line at a time (stdout and stderr alike); `result()` is null when
 * ebur128 printed no summary.
 */
export function logParser(): { line(l: string): void; result(): Analysis | null } {
  const peaks: number[] = [];
  const runs: { start: number; end: number | null }[] = [];
  /** Start of the block being printed, and of the last one, in seconds. */
  let blockAt = 0;
  let lastT = 0;
  let summary = false;
  let truePeakNext = false;
  let lufs: number | null = null;
  let truePeak: number | null = null;
  return {
    line(l) {
      // ametadata prints `frame:12 pts:52920 pts_time:1.2`, then `<key>=<dB>`.
      if (l.startsWith('frame:')) {
        const t = num(/pts_time:(\S+)/.exec(l)?.[1]);
        if (Number.isFinite(t)) lastT = blockAt = t;
        return;
      }
      if (l.startsWith(PEAK_KEY)) {
        const bin = Math.floor(blockAt * 10 + 1e-6);
        const v = Math.min(255, Math.round(10 ** (num(l.slice(PEAK_KEY.length + 1)) / 20) * 255));
        peaks[bin] = Math.max(peaks[bin] ?? 0, v || 0);
        return;
      }
      const start = /silence_start:\s*(\S+)/.exec(l)?.[1];
      if (start !== undefined) {
        runs.push({ start: Math.max(0, num(start)), end: null });
        return;
      }
      const end = /silence_end:\s*([^\s|]+)/.exec(l)?.[1];
      if (end !== undefined) {
        const run = runs.at(-1);
        if (run) run.end = num(end);
        return;
      }
      if (/\bSummary:/.test(l)) summary = true;
      if (!summary) return;
      const i = /^\s*I:\s*(\S+)\s+LUFS/.exec(l)?.[1];
      if (i !== undefined) {
        const v = num(i);
        lufs = Number.isFinite(v) && v > SILENT_LUFS ? v : null;
      }
      if (/True peak:/.test(l)) truePeakNext = true;
      const p = /^\s*Peak:\s*(\S+)\s+dBFS/.exec(l)?.[1];
      if (p !== undefined && truePeakNext) {
        const v = num(p);
        truePeak = Number.isFinite(v) ? v : null;
        truePeakNext = false;
      }
    },
    result() {
      if (!summary) return null;
      // A run reaches the end if ffmpeg never closed it (older builds) or closed it at EOF
      // (newer builds), after the last block started.
      const toEnd = (r: { end: number | null }): boolean => r.end === null || r.end >= lastT - 0.05;
      const ms = (s: number): number => Math.round(s * 1000);
      let silenceStartMs = 0;
      let silenceEndMs: number | null = null;
      const first = runs[0];
      const last = runs.at(-1);
      // All silence is left alone: skipping it would skip the whole track.
      if (first && first.start <= 0.05 && !toEnd(first)) silenceStartMs = ms(first.end ?? 0);
      if (last && toEnd(last) && last.start > 0.05) silenceEndMs = ms(last.start);
      const waveform = Uint8Array.from(peaks, (v) => v || 0); // a bin no block started in is 0
      return { lufs, truePeak, silenceStartMs, silenceEndMs, peaks: waveform };
    },
  };
}

export interface AnalyzeDeps {
  tools: Pick<ToolManager, 'resolve'>;
  userData: string;
}

/**
 * No output for this long and ffmpeg has hung. Peaks arrive in 32 KB writes, about 40 s of audio
 * each: generous, for a low-priority process on a busy machine.
 */
const STALL_MS = 5 * 60_000;
/** Kept for the log when ffmpeg fails: its last lines on stderr. */
const KEPT = 5;

/**
 * Analyzes one library file. Tool errors (`TOOL_*`) mean ffmpeg can't run at all; every other
 * failure is the file's.
 */
export async function analyzeFile(
  target: { path: string; root: string },
  deps: AnalyzeDeps,
  o: { signal: AbortSignal; durationMs: number | null; sampleRate: number | null },
): Promise<Result<Analysis>> {
  const format = DEMUXERS[extensionOf(target.path)];
  if (!format) return err('ANALYSIS_UNSUPPORTED', 'error.analysis.unsupported');
  const real = await realpath(target.path).catch(() => null);
  const root = await realpath(target.root).catch(() => null);
  if (!real || !root) return err('ANALYSIS_MISSING', 'error.analysis.missing');
  if (!isInside(real, root)) return err('SECURITY_PATH', 'error.download.securityPath');
  const head = Buffer.alloc(12);
  try {
    const fh = await open(real, 'r');
    try {
      await fh.read(head, 0, 12, 0);
    } finally {
      await fh.close();
    }
  } catch {
    return err('ANALYSIS_MISSING', 'error.analysis.missing');
  }
  if (!format.magic(head)) return err('ANALYSIS_UNSUPPORTED', 'error.analysis.unsupported');

  const ffmpeg = await deps.tools.resolve('ffmpeg');
  if (!ffmpeg.ok) return ffmpeg;
  const parser = logParser();
  const kept: string[] = [];
  const run = runTool(ffmpeg.value, analysisArgs(format.demuxer, real, o.sampleRate), {
    cwd: dirname(real),
    env: toolEnv({ userData: deps.userData, tmpDir: tmpdir(), toolDirs: [] }),
    signal: o.signal,
    background: true,
    totalMs: Math.max(10 * 60_000, 3 * (o.durationMs ?? 3_600_000)),
    onLine: (line, stream) => {
      run.arm(STALL_MS);
      parser.line(line);
      if (stream === 'err') {
        kept.push(line);
        if (kept.length > KEPT) kept.shift();
      }
    },
  });
  run.arm(STALL_MS);
  const { code, ending } = await run.done;
  if (ending !== 'exit') return { ok: false, error: ENDINGS[ending] };
  const result = code === 0 ? parser.result() : null;
  if (!result) {
    for (const l of kept) logLine(basename(ffmpeg.value), l);
    return err('ANALYSIS_FAILED', 'error.analysis.failed');
  }
  return ok(result);
}
