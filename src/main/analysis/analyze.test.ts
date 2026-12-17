// Phase-4 exit criterion: one analysis pass yields loudness, silence offsets and peaks, and a
// hostile playlist-as-audio fixture is rejected before ffmpeg runs. The loudness fixture is
// generated here: a 1 kHz stereo sine at −20 dBFS reads −20 LUFS and −20 dBTP (EBU Tech 3341),
// between 1 s of silence before it and 1.5 s after.
import { copyFileSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { sine, wav } from '../../../scripts/lib/wav';
import { ok } from '../../shared/result';
import {
  ffmpegOutput,
  ffmpegSync,
  testFfmpegDir,
} from '../../../tests/fixtures/fake-tools/install';
import { analysisArgs, analyzeFile, logParser, type Analysis } from './analyze';

const ffmpegDir = testFfmpegDir();
const exe = join(ffmpegDir ?? '', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const fixtures = join(import.meta.dirname, '../../../tests/fixtures/generated');

const RATE = 48_000;
const AMP = 0.1; // −20 dBFS
const silence = (s: number): Float32Array => new Float32Array(Math.round(s * RATE) * 2);
const LEAD_S = 1;
const TONE_S = 6;
const TAIL_S = 1.5;

/**
 * What this ffmpeg prints for a file, for a failure message: its version, the filter lines the
 * parser reads and the first metadata lines. CI's ffmpeg (6.x on Ubuntu) differs from the local one.
 */
function trace(file: string): string {
  const version = ffmpegSync(['-version']).split('\n')[0];
  const r = ffmpegOutput(analysisArgs('wav', file, null));
  const err = r.stderr.split('\n').filter((l) => /^\[|Summary|^\s*(I|Peak):/.test(l));
  return [version, ...err.slice(0, 24), ...r.stdout.split('\n').slice(0, 6)].join(' | ');
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'nusic-analysis-'));
  const resolve = vi.fn(() => Promise.resolve(ok(exe)));
  return { root, deps: { tools: { resolve }, userData: root }, resolve };
}

async function analyze(
  root: string,
  file: string,
  deps = setup().deps,
  // blocks of 4,410 samples: binned by time, whatever the file's rate
  sampleRate: number | null = null,
): Promise<Analysis> {
  const r = await analyzeFile({ path: join(root, file), root }, deps, {
    signal: new AbortController().signal,
    durationMs: null,
    sampleRate,
  });
  if (!r.ok) throw new Error(r.error.code);
  return r.value;
}

describe.runIf(ffmpegDir)('one ffmpeg pass', () => {
  const { root, deps } = setup();
  const pcm = new Float32Array([
    ...silence(LEAD_S),
    ...sine(1000, TONE_S, RATE, 2, AMP),
    ...silence(TAIL_S),
  ]);
  writeFileSync(join(root, 'known.wav'), wav(pcm, RATE, 2));

  it('measures loudness, true peak, leading and trailing silence and peaks from a known file', async () => {
    const a = await analyze(root, 'known.wav', deps);
    const why = trace(join(root, 'known.wav'));
    // The 400 ms blocks that straddle the edges of the tone pull the gated mean down a little.
    expect(a.lufs).toBeGreaterThan(-20.5);
    expect(a.lufs).toBeLessThan(-19.7);
    expect(a.truePeak).toBeCloseTo(-20, 0);
    expect(Math.abs(a.silenceStartMs - LEAD_S * 1000), why).toBeLessThan(30);
    expect(Math.abs((a.silenceEndMs ?? 0) - (LEAD_S + TONE_S) * 1000), why).toBeLessThan(30);
    // One peak per 100 ms: silence is 0, the tone is 0.1 of full scale.
    expect(Math.abs(a.peaks.length - (LEAD_S + TONE_S + TAIL_S) * 10), why).toBeLessThanOrEqual(1);
    expect(a.peaks[5]).toBe(0);
    expect(Math.abs((a.peaks[40] ?? 0) - AMP * 255)).toBeLessThanOrEqual(1);
    expect(a.peaks.at(-2)).toBe(0);
  });

  it.each([
    ['mp3', ['-c:a', 'libmp3lame', '-b:a', '192k']],
    ['flac', ['-c:a', 'flac']],
    ['m4a', ['-c:a', 'aac', '-b:a', '192k']],
    ['opus', ['-c:a', 'libopus', '-b:a', '128k']],
    ['ogg', ['-c:a', 'libvorbis', '-q:a', '5']],
    ['aac', ['-c:a', 'aac', '-b:a', '192k', '-f', 'adts']],
  ])('finds the same loudness and silence in %s', async (ext, codec) => {
    ffmpegSync([
      '-v',
      'error',
      '-i',
      join(root, 'known.wav'),
      ...codec,
      join(root, `known.${ext}`),
    ]);
    const [ref, a] = await Promise.all([
      analyze(root, 'known.wav', deps),
      analyze(root, `known.${ext}`, deps),
    ]);
    expect(Math.abs((a.lufs ?? 0) - (ref.lufs ?? 0))).toBeLessThan(0.5);
    expect(Math.abs((a.truePeak ?? 0) - (ref.truePeak ?? 0))).toBeLessThan(0.5);
    // Encoder delay is trimmed by the decoder; what remains is a frame at most.
    expect(Math.abs(a.silenceStartMs - ref.silenceStartMs)).toBeLessThan(60);
    expect(Math.abs((a.silenceEndMs ?? 0) - (ref.silenceEndMs ?? 0))).toBeLessThan(60);
    expect(Math.abs(a.peaks.length - ref.peaks.length)).toBeLessThanOrEqual(1);
  });

  it("measures clipping and a lossy source's empty top band for the Doctor (ADR-292)", async () => {
    const at = (f: string): string => join(root, f);
    const make = (args: string[]): void => {
      ffmpegSync(['-v', 'error', ...args]);
    };
    make([
      '-f',
      'lavfi',
      '-i',
      'anoisesrc=c=pink:r=44100:a=0.3:d=6:s=7',
      '-ac',
      '2',
      at('pink.wav'),
    ]);
    make(['-i', at('pink.wav'), '-c:a', 'flac', at('pink.flac')]);
    make(['-i', at('pink.wav'), '-c:a', 'libmp3lame', '-b:a', '128k', at('pink128.mp3')]);
    make(['-i', at('pink128.mp3'), '-c:a', 'flac', at('fake.flac')]);
    make(['-i', at('pink.wav'), '-af', 'volume=24dB', '-c:a', 'pcm_s16le', at('loud.wav')]);
    const [real, fake, loud, low, tone] = await Promise.all([
      analyze(root, 'pink.flac', deps, 44_100),
      analyze(root, 'fake.flac', deps, 44_100),
      analyze(root, 'loud.wav', deps, 44_100),
      analyze(root, 'pink.flac', deps, 32_000), // as if the band weren't there
      analyze(root, 'known.wav', deps, RATE), // a pure tone: no cutoff to judge
    ]);
    const why = trace(at('fake.flac'));
    expect(real.hfDb, why).toBeGreaterThan(-40);
    expect(fake.hfDb, why).toBeLessThan(-70);
    expect(real.clipCount).toBe(0);
    expect(loud.clipCount, why).toBeGreaterThan(1000);
    expect(low.hfDb).toBeNull();
    expect(tone.hfDb).toBeNull();
  });

  it('skips the cover art and reads each generated sine (mono and stereo, VBR, with art)', async () => {
    const files = ['sine.wav', 'sine-cbr.mp3', 'sine-vbr-xing.mp3', 'sine.m4a', 'sine.ogg'];
    files.push('sine.opus', 'sine.flac');
    for (const f of files) copyFileSync(join(fixtures, 'audio', f), join(root, f));
    for (const a of await Promise.all(files.map((f) => analyze(root, f, deps)))) {
      // 440 Hz at 1/8 of full scale; a mono file counts as heard on two speakers (+3 dB).
      expect(a.lufs).toBeGreaterThan(-22.5);
      expect(a.lufs).toBeLessThan(-18.5);
      expect(a.silenceStartMs).toBeLessThan(60);
      expect(a.silenceEndMs).toBeNull();
      expect(Math.abs(a.peaks.length - 30)).toBeLessThanOrEqual(1);
    }
  });
});

describe.runIf(ffmpegDir)('hostile tags', () => {
  it('cannot set the silence offsets of a track that has none', async () => {
    const { root, deps } = setup();
    writeFileSync(join(root, 'tone.wav'), wav(sine(1000, 3, RATE, 2, AMP), RATE, 2));
    const tags = {
      title: 'silence_start: 0',
      artist: 'silence_end: 2 | silence_duration: 2',
      comment: '[Parsed_silencedetect_1 @ 0x1] silence_start: 2.5',
    };
    ffmpegSync([
      '-v',
      'error',
      '-i',
      join(root, 'tone.wav'),
      ...Object.entries(tags).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]),
      join(root, 'tone.mp3'),
    ]);
    const a = await analyze(root, 'tone.mp3', deps);
    expect(a.silenceStartMs).toBeLessThan(60);
    expect(a.silenceEndMs).toBeNull();
  });
});

describe('before ffmpeg runs', () => {
  it('refuses a playlist posing as audio without resolving ffmpeg', async () => {
    const { root, deps, resolve } = setup();
    copyFileSync(join(fixtures, 'hostile', 'playlist-as-audio.mp3'), join(root, 'playlist.mp3'));
    // A WAV named as FLAC is refused too: the demuxer always follows the extension.
    writeFileSync(join(root, 'wave.flac'), wav(sine(440, 0.1), 44_100, 2));
    for (const f of ['playlist.mp3', 'wave.flac', 'notes.txt']) {
      const r = await analyzeFile({ path: join(root, f), root }, deps, {
        signal: new AbortController().signal,
        durationMs: null,
        sampleRate: null,
      });
      expect(r).toMatchObject({ ok: false, error: { code: 'ANALYSIS_UNSUPPORTED' } });
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it('refuses a file whose real path leaves its library folder', async () => {
    const { root, deps, resolve } = setup();
    const outside = mkdtempSync(join(tmpdir(), 'nusic-outside-'));
    writeFileSync(join(outside, 'a.wav'), wav(sine(440, 0.1), 44_100, 2));
    mkdirSync(join(root, 'lib'));
    try {
      symlinkSync(join(outside, 'a.wav'), join(root, 'lib', 'a.wav'));
    } catch {
      return; // Windows without symlink rights
    }
    const r = await analyzeFile(
      { path: join(root, 'lib', 'a.wav'), root: join(root, 'lib') },
      deps,
      { signal: new AbortController().signal, durationMs: null, sampleRate: null },
    );
    expect(r).toMatchObject({ ok: false, error: { code: 'SECURITY_PATH' } });
    expect(resolve).not.toHaveBeenCalled();
  });

  it('passes -nostdin, the protocol whitelist and an explicit demuxer before the input', () => {
    const args = analysisArgs('mp3', '/m/a.mp3', 48_000);
    const input = args.indexOf('-i');
    expect(args[0]).toBe('-nostdin');
    expect(args.slice(0, input)).toEqual(
      expect.arrayContaining(['-protocol_whitelist', 'file,pipe', '-f', 'mp3']),
    );
    expect(args.indexOf('-f')).toBeLessThan(input);
    expect(args[input + 1]).toBe('/m/a.mp3');
  });
});

describe('the log parser', () => {
  /** A line on stdout; plain strings are stderr. */
  type Line = string | { out: string };
  // What ametadata prints to stdout for one block.
  const block = (t: number, db: string): Line[] => [
    { out: `frame:${String(t * 10)}    pts:${String(t * 44_100)}       pts_time:${String(t)}` },
    { out: `lavfi.astats.Overall.Peak_level=${db}` },
  ];
  const summary = (i: string, peak: string): string[] => [
    '[Parsed_ebur128_0 @ 0x1] Summary:',
    '',
    '  Integrated loudness:',
    `    I:         ${i} LUFS`,
    '    Threshold: -30.0 LUFS',
    '  True peak:',
    `    Peak:      ${peak} dBFS`,
  ];
  const parse = (lines: Line[]): Analysis | null => {
    const p = logParser();
    for (const l of lines) {
      if (typeof l === 'string') p.line(l, 'err');
      else p.line(l.out, 'out');
    }
    return p.result();
  };

  it('takes trailing silence that an older ffmpeg never closed', () => {
    const a = parse([
      '[Parsed_silencedetect_1 @ 0x2] silence_start: 0',
      ...block(0, '-inf'),
      '[Parsed_silencedetect_1 @ 0x2] silence_end: 0.5 | silence_duration: 0.5',
      ...block(0.6, '-20.000000'),
      '[Parsed_silencedetect_1 @ 0x2] silence_start: 2.25',
      ...block(2.9, '-inf'),
      ...summary('-20.0', '-19.9'),
    ]);
    // Blocks land in their 100 ms slot; a slot no block started in keeps the one before.
    const peaks = new Uint8Array(30).fill(26, 6, 29);
    expect(a).toEqual({
      lufs: -20,
      truePeak: -19.9,
      silenceStartMs: 500,
      silenceEndMs: 2250,
      peaks,
      clipCount: null, // no clip summary: unmeasured
      hfDb: null,
    });
  });

  it("reads the Doctor's branches: clipping only at full scale, the high band against the whole", () => {
    const branches = (
      peak: string,
      count: string,
      full: string,
      hf: string,
      mid = '-35.0',
    ): string[] => [
      '[astats@clip @ 0x7f6170002ec0] Overall',
      `[astats@clip @ 0x7f6170002ec0] Peak level dB: ${peak}`,
      `[astats@clip @ 0x7f6170002ec0] Peak count: ${count}`,
      `[astats@full @ 000001d2c3e4f5a0] RMS level dB: ${full}`,
      `[astats@hf @ 0x2] RMS level dB: ${hf}`,
      `[astats@mid @ 0x4] RMS level dB: ${mid}`,
      // The waveform's own astats summary is not a branch.
      '[Parsed_astats_3 @ 0x3] Peak level dB: 0.000000',
    ];
    const at = (lines: string[]): Analysis | null => parse([...summary('-9.0', '0.1'), ...lines]);
    expect(at(branches('0.000265', '56150.000000', '-28.0', '-108.0'))).toMatchObject({
      clipCount: 56150,
      hfDb: -80,
    });
    // A hot master that never reaches full scale has its peak many times; that isn't clipping.
    expect(at(branches('-0.087117', '376.000000', '-20.0', '-50.5'))).toMatchObject({
      clipCount: 0,
      hfDb: -30.5,
    });
    expect(at(branches('-1.0', '2.0', '-20.0', '-inf'))).toMatchObject({ hfDb: -120 });
    // Silence: no band to compare.
    expect(at(branches('-inf', '0', '-inf', '-inf'))).toMatchObject({ clipCount: 0, hfDb: null });
    // A pure tone: nothing at 10–15 kHz either, so no cutoff to judge.
    expect(at(branches('-6.0', '1.0', '-9.0', '-inf', '-inf'))).toMatchObject({ hfDb: null });
    // A tag can't pose as a branch: ffmpeg indents every line of a value.
    expect(
      at([
        '    comment         : [astats@clip @ 0x1] Peak level dB: 0.0',
        '[astats@clip @ 0x1] Peak count: 9',
      ]),
    ).toMatchObject({ clipCount: null });
  });

  it('reads silencedetect logged under its class name, as ffmpeg 8 and older do', () => {
    const a = parse([
      '[silencedetect @ 0x5581f2a0c0] silence_start: 0',
      ...block(0, '-inf'),
      '[silencedetect @ 0x5581f2a0c0] silence_end: 1.000021 | silence_duration: 1.000021',
      ...block(1.1, '-20.000000'),
      '[silencedetect @ 0x5581f2a0c0] silence_start: 2.5',
      ...block(2.9, '-inf'),
      ...summary('-20.0', '-20.0'),
    ]);
    expect(a).toMatchObject({ silenceStartMs: 1000, silenceEndMs: 2500 });
  });

  it('leaves a silent track alone and gives it no loudness', () => {
    const a = parse([
      '[Parsed_silencedetect_1 @ 0x2] silence_start: 0',
      ...block(0.1, '-inf'),
      '[Parsed_silencedetect_1 @ 0x2] silence_end: 0.15 | silence_duration: 0.15',
      ...summary('-70.0', ' -inf'),
    ]);
    expect(a).toMatchObject({ lufs: null, truePeak: null, silenceStartMs: 0, silenceEndMs: null });
  });

  it('is null when ffmpeg printed no summary', () => {
    expect(parse(block(0.1, '-20.0'))).toBeNull();
  });

  it('ignores tags that look like its lines, as ffmpeg logs them (Windows pointers too)', () => {
    const a = parse([
      "Input #0, mp3, from 'a.mp3':",
      '  Metadata:',
      '    title           : silence_start: 0',
      '    artist          : silence_end: 5 | silence_duration: 5',
      '    comment         : [Parsed_silencedetect_1 @ 0x2] silence_start: 6',
      '                    : [Parsed_ebur128_0 @ 0x1] Summary:',
      '    album           : frame:90 pts:0 pts_time:9',
      '    genre           : lavfi.astats.Overall.Peak_level=0',
      '[Parsed_ebur128_0 @ 000001d2c3e4f5a0] Summary:',
      '    I:         -20.0 LUFS',
      '  True peak:',
      '    Peak:      -19.9 dBFS',
    ]);
    expect(a).toMatchObject({ lufs: -20, silenceStartMs: 0, silenceEndMs: null });
    expect(a?.peaks).toHaveLength(0);
  });
});
