// The runner against the fake yt-dlp (ADR-100), which replays captured output, and against the
// real ffmpeg for tagging.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseFile } from 'music-metadata';
import { describe, expect, it, vi } from 'vitest';
import { fakeTree, FAKE_AUDIO, testFfmpegDir } from '../../../tests/fixtures/fake-tools/install';
import { toolEnv } from '../tools/env';
import { downloadUrl, resolveUrl, tagMp3, TIMEOUTS, type Timeouts } from './runner';
import { downloadArgs, resolveArgs } from './ytdlp';

const ffmpegDir = testFfmpegDir();
const FFMPEG = ffmpegDir
  ? join(ffmpegDir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
  : '';

function setup(): {
  exe: string;
  staging: string;
  ctx: { cwd: string; env: Record<string, string>; signal: AbortSignal };
  args: (url: string) => { resolve: string[]; download: string[] };
  log: () => string[];
  abort: () => void;
} {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-runner-'));
  const exe = fakeTree(join(dir, 'tool'));
  const staging = join(dir, 'staging', 'job');
  const tmp = join(staging, '.tmp');
  mkdirSync(tmp, { recursive: true });
  const env = toolEnv({ userData: dir, tmpDir: tmp, toolDirs: [] });
  const ac = new AbortController();
  const o = { deno: null, cacheDir: join(dir, 'cache'), ffmpegDir: ffmpegDir ?? '', staging, tmp };
  return {
    exe,
    staging,
    ctx: { cwd: staging, env, signal: ac.signal },
    args: (url) => ({ resolve: resolveArgs(o, url), download: downloadArgs(o, url) }),
    log: () =>
      readFileSync(join(dir, 'toolhome', 'fake-yt-dlp.log'), 'utf8')
        .trim()
        .split('\n'),
    abort: () => {
      ac.abort();
    },
  };
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Room for a cold start of the fake's Node.js, which can take a second on Windows CI.
const quick: Timeouts = { resolveMs: 10_000, stallMs: 1_500, ppMinMs: 8_000 };
const IA = 'https://archive.org/details/musopen-chopin/Prelude+Op.+28+no.+14.mp3';

describe('downloads runner (fake yt-dlp)', () => {
  it('resolves, then downloads through every stage to the NUSIC_DONE report', async () => {
    const s = setup();
    const resolved = await resolveUrl(s.exe, s.args(IA).resolve, s.ctx);
    expect(resolved).toMatchObject({ ok: true, value: { duration: 32.35, _type: 'video' } });

    const stages: string[] = [];
    const fractions: number[] = [];
    const done = await downloadUrl(s.exe, s.args(IA).download, {
      ...s.ctx,
      durationS: 32.35,
      onStage: (stage, f) => {
        if (stages.at(-1) !== stage) stages.push(stage);
        if (f?.fraction != null) fractions.push(f.fraction);
      },
    });
    expect(done).toMatchObject({
      ok: true,
      value: { track: 'Prelude Op. 28 no. 14', uploader: 'aaron@musopen.org' },
    });
    expect(stages).toEqual(['downloading', 'postprocessing']);
    // The 100% line may arrive after post-processing began (stdout and stderr have no order, and
    // Windows reorders them), and is then ignored; parsing it is ytdlp.test.ts's job.
    expect(fractions.length).toBeGreaterThan(0);
    for (const [i, f] of fractions.entries()) {
      expect(f).toBeGreaterThanOrEqual(fractions[i - 1] ?? 0);
      expect(f).toBeLessThanOrEqual(1);
    }
    expect(readdirSync(s.staging).filter((f) => f.endsWith('.mp3'))).toHaveLength(1);
    // The URL always follows `--`, after every option.
    for (const line of s.log()) expect(line.endsWith(`-- ${IA}`)).toBe(true);
  });

  it('maps a failed resolve to an error code and nothing else', async () => {
    const s = setup();
    const r = await resolveUrl(
      s.exe,
      s.args('https://archive.org/details/nusic-unavailable').resolve,
      s.ctx,
    );
    expect(r).toEqual({
      ok: false,
      error: { code: 'UNAVAILABLE', messageKey: 'error.download.unavailable' },
    });
  });

  it('lets a silent post-processor finish inside its allowance', async () => {
    const s = setup();
    const r = await downloadUrl(
      s.exe,
      s.args('https://archive.org/details/nusic-slow-pp').download,
      { ...s.ctx, durationS: 1, onStage: () => undefined },
      quick, // the post-processor is silent for 3 s, twice the stall timeout
    );
    expect(r.ok).toBe(true);
  });

  it('ignores a progress line that arrives after post-processing began', async () => {
    const s = setup();
    const stages: string[] = [];
    const r = await downloadUrl(
      s.exe,
      s.args('https://archive.org/details/nusic-late-progress').download,
      {
        ...s.ctx,
        durationS: 1,
        onStage: (stage) => {
          if (stages.at(-1) !== stage) stages.push(stage);
        },
      },
      quick, // then 3 s of silence: twice the stall timeout, inside the post-processor's
    );
    expect(r.ok).toBe(true);
    expect(stages).toEqual(['postprocessing']);
  });

  it('kills a stalled download with its whole process tree', async () => {
    const s = setup();
    const t0 = Date.now();
    const r = await downloadUrl(
      s.exe,
      s.args('https://archive.org/details/nusic-stall').download,
      { ...s.ctx, durationS: 30, onStage: () => undefined },
      quick,
    );
    expect(r).toEqual({
      ok: false,
      error: { code: 'TIMEOUT', messageKey: 'error.download.timeout' },
    });
    expect(Date.now() - t0).toBeLessThan(10_000);
    const pids = s.log().map((l) => Number(l.split(' ')[0]));
    expect(pids).toHaveLength(2); // the script and its sleep
    await vi.waitFor(() => {
      for (const pid of pids) expect(alive(pid)).toBe(false);
    });
  });

  it('cancel kills the process tree at once', async () => {
    const s = setup();
    const run = downloadUrl(
      s.exe,
      s.args('https://archive.org/details/nusic-stall').download,
      {
        ...s.ctx,
        durationS: 30,
        onStage: (stage) => {
          if (stage === 'downloading') s.abort();
        },
      },
      TIMEOUTS,
    );
    expect(await run).toEqual({
      ok: false,
      error: { code: 'CANCELED', messageKey: 'error.download.canceled' },
    });
    const pids = s.log().map((l) => Number(l.split(' ')[0]));
    await vi.waitFor(() => {
      for (const pid of pids) expect(alive(pid)).toBe(false);
    });
  });
});

describe.skipIf(!ffmpegDir)('tagMp3 (real ffmpeg)', () => {
  it('replaces the tags and keeps the audio frames and the Xing/LAME header', async () => {
    const s = setup();
    const out = join(s.staging, 'tagged.mp3');
    const title = 'Hostile <script>"/../x" ✓';
    const r = await tagMp3(FFMPEG, FAKE_AUDIO, out, { title, artist: 'Ärtist, Two' }, s.ctx);
    expect(r).toEqual({ ok: true, value: undefined });
    const before = await parseFile(FAKE_AUDIO, { duration: true });
    const after = await parseFile(out, { duration: true });
    expect(after.common.title).toBe(title);
    expect(after.common.artist).toBe('Ärtist, Two');
    expect(after.common.album).toBeUndefined();
    expect(after.common.picture).toBeUndefined();
    expect(after.format.tagTypes).toEqual(['ID3v2.4']);
    expect(after.format.duration).toBeCloseTo(before.format.duration ?? 0, 3);
    expect(readFileSync(out).includes(Buffer.from('Xing'))).toBe(true);
  });

  it('fails cleanly on a file that is not MP3', async () => {
    const s = setup();
    const r = await tagMp3(
      FFMPEG,
      s.exe,
      join(s.staging, 'x.mp3'),
      { title: 't', artist: 'a' },
      s.ctx,
    );
    expect(r.ok ? null : r.error.code).toBe('TAGGING_FAILED');
  });
});
