// One ffmpeg pass per track (phase-4 §4.2, ADR-230): ebur128 measures integrated loudness and
// true peak, silencedetect logs the silent stretches, and astats prints each 100 ms block's peak
// (the waveform) to stdout, all in one decode. Two side branches feed the Library Doctor (4.8,
// ADR-292): how often the audio hits 16-bit full scale (clipping), and a minute's energy above
// 19.5 kHz against its whole band (a lossy source's cutoff). The analyzer utility runs this, so
// main never forks for a track (ADR-535): it reads only ffmpeg's text, and ffmpeg parses the file
// in its own process, started through the downloads runner (security.md §3).
//
// security.md threat 5: the file's real path must be inside its library root and its first bytes
// must look like the format its extension names, so a playlist posing as audio is refused before
// ffmpeg runs. ffmpeg then gets -nostdin, -protocol_whitelist and that demuxer, so it could not
// follow one anyway.
import { open, realpath } from 'node:fs/promises';
import { basename } from 'node:path';
import { AUDIO_MAGIC, MAGIC_WINDOW } from '../../shared/audio-magic';
import { err, ok, type Result } from '../../shared/result';
import { extensionOf } from '../../shared/scanner-protocol';
import { ENDINGS, logLine, runTool } from '../downloads/runner';
import { toolEnv, toolScratch } from '../tools/env';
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
  /**
   * Occasions the audio, as 16-bit, reached full scale; 0 when it never did, null when ffmpeg
   * gave no count (ADR-292).
   */
  clipCount: number | null;
  /**
   * Energy above HF_HZ against the whole band, in dB; null for a low rate, or when 10–15 kHz is
   * empty too (a pure tone, silence): then there is no cutoff to see.
   */
  hfDb: number | null;
}

/** The high band starts here: above what a 192 kbps MP3 keeps, below what a CD holds (ADR-292). */
export const HF_HZ = 19_500;
/** The high band is measured over this much audio from the middle of the track. */
const HF_SPAN_S = 60;
/** -inf (an empty band) is stored as this. */
const HF_FLOOR_DB = -120;
/** 10–15 kHz this far below the whole: nothing up there to judge a cutoff by. */
const MID_EMPTY_DB = -60;

const ogg = { demuxer: 'ogg', magic: AUDIO_MAGIC.ogg };
const aiff = { demuxer: 'aiff', magic: AUDIO_MAGIC.aiff };

/**
 * By extension (scanner-protocol's SUPPORTED_EXT and FALLBACK_EXT): the demuxer ffmpeg must use,
 * and its magic. The fallback transcode (phase-4 §4.4) vets files the same way.
 */
export const DEMUXERS: Readonly<
  Record<string, { demuxer: string; magic: (h: Uint8Array) => boolean }>
> = {
  '.mp3': { demuxer: 'mp3', magic: AUDIO_MAGIC.mp3 },
  '.m4a': { demuxer: 'mov', magic: AUDIO_MAGIC.m4a },
  '.aac': { demuxer: 'aac', magic: AUDIO_MAGIC.aac },
  '.ogg': ogg,
  '.oga': ogg,
  '.opus': ogg,
  '.flac': { demuxer: 'flac', magic: AUDIO_MAGIC.flac },
  '.wav': { demuxer: 'wav', magic: AUDIO_MAGIC.wav },
  '.wma': { demuxer: 'asf', magic: AUDIO_MAGIC.wma },
  '.aif': aiff,
  '.aiff': aiff,
  '.aifc': aiff,
  '.ape': { demuxer: 'ape', magic: AUDIO_MAGIC.ape },
  '.wv': { demuxer: 'wv', magic: AUDIO_MAGIC.wv },
};

/**
 * The whole ffmpeg command line for one file (tests check the threat-5 flags). The per-block
 * peaks go to stdout, which ffmpeg buffers: logging them would cost main one pipe read per line
 * (ADR-234). The Doctor's branches (ADR-292) log one summary each when ffmpeg ends, under their
 * own names: `astats@clip`, and over a minute from the middle `astats@full`, `astats@hf` and
 * `astats@mid` (10–15 kHz).
 */
export function analysisArgs(
  demuxer: string,
  file: string,
  sampleRate: number | null,
  durationMs: number | null = null,
): string[] {
  const block = Math.max(1, Math.round((sampleRate ?? 44_100) / 10));
  const main = [
    'ebur128=peak=true:dualmono=true:framelog=verbose',
    `silencedetect=n=${String(SILENCE_DB)}dB:d=${String(SILENCE_MIN_S)}`,
    `asetnsamples=n=${String(block)}:p=0`,
    'astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=Peak_level',
    `ametadata=mode=print:key=${PEAK_KEY}:file=-`,
    'anull',
  ].join(',');
  const stats = (name: string, measures: string): string =>
    `astats@${name}=measure_perchannel=none:measure_overall=${measures},anullsink`;
  const branches = [`[c]aformat=sample_fmts=s16,${stats('clip', 'Peak_level+Peak_count')}`];
  // Only where the band exists: a 32 kHz file has nothing above 16 kHz.
  if ((sampleRate ?? 0) >= 44_100) {
    const from = Math.max(0, ((durationMs ?? 0) / 1000 - HF_SPAN_S) / 2).toFixed(1);
    const steep = (filter: string, hz: number): string =>
      Array<string>(4)
        .fill(`${filter}=f=${String(hz)}`)
        .join(',');
    branches.push(
      `[x]atrim=start=${from}:duration=${String(HF_SPAN_S)},aformat=channel_layouts=mono,asplit=3[f][h][p]`,
      `[f]${stats('full', 'RMS_level')}`,
      `[h]${steep('highpass', HF_HZ)},${stats('hf', 'RMS_level')}`,
      `[p]${steep('highpass', 10_000)},${steep('lowpass', 15_000)},${stats('mid', 'RMS_level')}`,
    );
  }
  const split = branches.length > 1 ? 'asplit=3[m][c][x]' : 'asplit=2[m][c]';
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
    // Only the first audio stream feeds the graph: the cover art is never decoded.
    '-filter_complex',
    [`[0:a:0]${split}`, `[m]${main}[o]`, ...branches].join(';'),
    '-map',
    '[o]',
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
 * A filter's own log line: `[Parsed_<filter>_<n> @ <pointer>] <text>` (ffmpeg 9), or
 * `[<filter> @ <pointer>] <text>` where a filter logs under its own class (silencedetect up to
 * ffmpeg 8, as Ubuntu ships). ffmpeg also logs every tag of the file, but indents each line of a
 * value, so a tag can't pose as one of these.
 */
const FILTER_LINE = /^\[(?:Parsed_)?(ebur128|silencedetect)(?:_\d+)? @ (?:0x)?[0-9a-fA-F]+\] (.*)$/;
/** A Doctor branch's summary line (ADR-292), under the name analysisArgs gave its astats. */
const BRANCH_LINE =
  /^\[astats@(clip|full|hf|mid) @ (?:0x)?[0-9a-fA-F]+\] (Peak level dB|Peak count|RMS level dB): (\S+)$/;

/**
 * Reads ffmpeg's output one line at a time: the peaks from stdout, the rest from stderr.
 * `result()` is null when ebur128 printed no summary.
 */
export function logParser(): {
  line(l: string, stream: 'out' | 'err'): void;
  result(): Analysis | null;
} {
  const peaks: (number | undefined)[] = []; // sparse: a slot no block started in is a hole
  const runs: { start: number; end: number | null }[] = [];
  /** Start of the block being printed, and of the last one, in seconds. */
  let blockAt = 0;
  let lastT = 0;
  let summary = false;
  let truePeakNext = false;
  let lufs: number | null = null;
  let truePeak: number | null = null;
  /** The Doctor branches' summaries, by `<branch> <measure>`. */
  const branch = new Map<string, number>();
  return {
    line(l, stream) {
      if (stream === 'out') {
        // ametadata prints `frame:12 pts:52920 pts_time:1.2`, then `<key>=<dB>`.
        if (l.startsWith('frame:')) {
          const t = num(/ pts_time:(\S+)$/.exec(l)?.[1]);
          if (Number.isFinite(t)) lastT = blockAt = t;
        } else if (l.startsWith(`${PEAK_KEY}=`)) {
          const bin = Math.floor(blockAt * 10 + 1e-6);
          const db = num(l.slice(PEAK_KEY.length + 1));
          const v = Math.min(255, Math.round(10 ** (db / 20) * 255)) || 0;
          peaks[bin] = Math.max(peaks[bin] ?? 0, v);
        }
        return;
      }
      const b = BRANCH_LINE.exec(l);
      if (b) {
        branch.set(`${b[1] ?? ''} ${b[2] ?? ''}`, num(b[3]));
        return;
      }
      const filter = FILTER_LINE.exec(l);
      if (filter) {
        const text = filter[2] ?? '';
        const start = /^silence_start: (\S+)$/.exec(text)?.[1];
        if (start !== undefined) runs.push({ start: Math.max(0, num(start)), end: null });
        const end = /^silence_end: ([^\s|]+) \|/.exec(text)?.[1];
        const run = runs.at(-1);
        if (end !== undefined && run) run.end = num(end);
        if (filter[1] === 'ebur128' && text === 'Summary:') summary = true;
        return;
      }
      // The summary's own lines follow it unprefixed; nothing from the file is logged after it.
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
      // A block longer than 100 ms (a file whose rate is overstated) leaves the next bin empty.
      let prev = 0;
      const waveform = Uint8Array.from(peaks, (v) => (prev = v ?? prev));
      // Full scale as 16-bit is −0.0003 dBFS: nothing below it reached full scale.
      // No summary (another ffmpeg's log): unmeasured, not unclipped.
      const peak = branch.get('clip Peak level dB');
      const clipCount =
        peak === undefined
          ? null
          : peak > -0.01
            ? Math.round(branch.get('clip Peak count') ?? 0)
            : 0;
      const full = branch.get('full RMS level dB') ?? -Infinity;
      const hf = branch.get('hf RMS level dB');
      const mid = branch.get('mid RMS level dB') ?? -Infinity;
      const hfDb =
        hf === undefined || !Number.isFinite(full) || !(mid - full > MID_EMPTY_DB)
          ? null
          : Math.max(HF_FLOOR_DB, hf - full);
      return { lufs, truePeak, silenceStartMs, silenceEndMs, peaks: waveform, clipCount, hfDb };
    },
  };
}

export interface AnalyzeDeps {
  tools: Pick<ToolManager, 'resolve'>;
  userData: string;
  /** The tool started: the analyzer utility tells main, which kills it if the utility dies. */
  spawned?: (pid: number) => void;
}

/**
 * No output for this long and ffmpeg has hung. Peaks arrive in 32 KB writes, about 40 s of audio
 * each: generous, for a low-priority process on a busy machine.
 */
const STALL_MS = 5 * 60_000;
/** Kept for the log when ffmpeg fails: its last lines on stderr. */
const KEPT = 5;
/** The longest one ffmpeg run may take: three times the song, at least 10 min (an hour if unknown). */
export const analysisLimitMs = (durationMs: number | null): number =>
  Math.max(10 * 60_000, 3 * (durationMs ?? 3_600_000));

/**
 * A library file ffmpeg may open (threat 5): its real path inside its root, its first bytes the
 * format its extension names; with the demuxer to force.
 */
export async function vet(target: {
  path: string;
  root: string;
}): Promise<Result<{ real: string; demuxer: string }>> {
  const format = DEMUXERS[extensionOf(target.path)];
  if (!format) return err('ANALYSIS_UNSUPPORTED', 'error.analysis.unsupported');
  const real = await realpath(target.path).catch(() => null);
  const root = await realpath(target.root).catch(() => null);
  if (!real || !root) return err('ANALYSIS_MISSING', 'error.analysis.missing');
  if (!isInside(real, root)) return err('SECURITY_PATH', 'error.download.securityPath');
  const head = Buffer.alloc(MAGIC_WINDOW);
  const read = await open(real, 'r')
    .then((fh) => fh.read(head, 0, MAGIC_WINDOW, 0).finally(() => fh.close()))
    .catch(() => null);
  if (!read) return err('ANALYSIS_MISSING', 'error.analysis.missing');
  if (!format.magic(head.subarray(0, read.bytesRead)))
    return err('ANALYSIS_UNSUPPORTED', 'error.analysis.unsupported');
  return ok({ real, demuxer: format.demuxer });
}

/**
 * Analyzes one library file. Tool errors (`TOOL_*`) mean ffmpeg can't run at all; every other
 * failure is the file's.
 */
export async function analyzeFile(
  target: { path: string; root: string },
  deps: AnalyzeDeps,
  o: { signal: AbortSignal; durationMs: number | null; sampleRate: number | null },
): Promise<Result<Analysis>> {
  const vetted = await vet(target);
  if (!vetted.ok) return vetted;
  const { real, demuxer } = vetted.value;
  const ffmpeg = await deps.tools.resolve('ffmpeg');
  if (!ffmpeg.ok) return ffmpeg;
  const parser = logParser();
  const kept: string[] = [];
  const scratch = await toolScratch(deps.userData);
  const run = runTool(ffmpeg.value, analysisArgs(demuxer, real, o.sampleRate, o.durationMs), {
    cwd: scratch,
    env: toolEnv({ userData: deps.userData, tmpDir: scratch, toolDirs: [] }),
    signal: o.signal,
    background: true,
    totalMs: analysisLimitMs(o.durationMs),
    onLine: (line, stream) => {
      run.arm(STALL_MS);
      parser.line(line, stream);
      if (stream === 'err') {
        kept.push(line);
        if (kept.length > KEPT) kept.shift();
      }
    },
  });
  if (run.pid !== undefined) deps.spawned?.(run.pid);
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
