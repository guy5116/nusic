// The runner against the fake yt-dlp (ADR-100), which replays captured output, and against the
// real ffmpeg for tagging.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fakeTree, testFfmpegDir } from '../../../tests/fixtures/fake-tools/install';
import { fixesFor, type Fix } from '../../shared/downloads';
import { hasKey } from '../../shared/i18n';
import { toolEnv } from '../tools/env';
import { downloadUrl, resolveUrl, runTool, TIMEOUTS, type Timeouts } from './runner';
import { downloadArgs, resolveArgs } from './ytdlp';

const ffmpegDir = testFfmpegDir();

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
    args: (url) => ({
      resolve: resolveArgs(o, url),
      download: downloadArgs({ ...o, format: 'mp3', mp3Quality: 'v0' }, url),
    }),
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
    for (const line of s.log().filter((l) => !l.endsWith(' sleep')))
      expect(line.endsWith(`-- ${IA}`)).toBe(true);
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

  it('times the thumbnail converted before the download without leaving the download stage', async () => {
    const s = setup();
    const stages: string[] = [];
    const r = await downloadUrl(
      s.exe,
      s.args('https://archive.org/details/nusic-thumb-first').download,
      {
        ...s.ctx,
        durationS: 1,
        onStage: (stage) => {
          if (stages.at(-1) !== stage) stages.push(stage);
        },
      },
      quick, // the download's 3 s outlast the 1.5 s stall allowance, a progress line a second
    );
    expect(r.ok).toBe(true);
    expect(stages).toEqual(['downloading', 'postprocessing']);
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
    await vi.waitFor(
      () => {
        for (const pid of pids) expect(alive(pid)).toBe(false);
      },
      { timeout: 20_000, interval: 50 },
    );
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
    await vi.waitFor(
      () => {
        for (const pid of pids) expect(alive(pid)).toBe(false);
      },
      { timeout: 20_000, interval: 50 },
    );
  });
});

/**
 * Every row of ytdlp-runner.md §6, replayed by the fake yt-dlp from its scenario (captured where
 * the failure can be made without a real site, else transcribed from yt-dlp's source) through the
 * runner, as a job would meet it; TIMEOUT is the stall test above.
 */
describe('ytdlp-runner.md §6, row by row', () => {
  // The fix column as built (ADR-145), the main fix first.
  const rows: [scenario: string, code: string, fixes: Fix[]][] = [
    ['botcheck', 'YT_BOT_CHECK', ['wait', 'update']],
    ['ratelimit', 'RATE_LIMITED', ['wait']],
    ['sessionlimit', 'RATE_LIMITED', ['wait']],
    ['jsruntime', 'JS_RUNTIME', ['diagnostics', 'update']],
    ['potoken', 'PO_TOKEN', ['update']],
    ['forbidden', 'HTTP_403', ['update', 'retry']],
    ['noformat', 'NO_FORMAT', ['update']],
    ['unavailable', 'UNAVAILABLE', ['skip']], // a resolve, below
    ['geo', 'GEO_BLOCKED', ['skip']],
    ['agegate', 'AGE_GATE', ['skip']],
    ['members', 'MEMBERS_ONLY', ['skip']],
    ['upcoming', 'LIVE', ['skip']],
    ['toolarge', 'TOO_LARGE', ['raiseLimit']],
    ['offline', 'OFFLINE', ['retry']],
    ['noffmpeg', 'FFMPEG_MISSING', ['tools']],
    ['diskfull', 'DISK_FULL', ['folders']],
  ];
  it.each(rows)(
    'nusic-%s → %s, with a message, fixes %j and no tool output',
    async (scenario, code, fixes) => {
      const s = setup();
      const url = `https://archive.org/details/nusic-${scenario}`;
      const r =
        scenario === 'unavailable'
          ? await resolveUrl(s.exe, s.args(url).resolve, s.ctx)
          : await downloadUrl(
              s.exe,
              s.args(url).download,
              { ...s.ctx, durationS: 30, onStage: () => undefined },
              quick,
            );
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.error.code).toBe(code);
      expect(r.error.detail).toBeUndefined();
      expect(hasKey(r.error.messageKey)).toBe(true);
      expect(fixesFor(code)).toEqual(fixes);
    },
  );
});

it('runs background work at the lowest CPU priority', async () => {
  const lines: string[] = [];
  const run = runTool(process.execPath, ['-e', "console.log(require('node:os').getPriority())"], {
    cwd: tmpdir(),
    env: { ...(process.env as Record<string, string>), ELECTRON_RUN_AS_NODE: '1' },
    signal: new AbortController().signal,
    totalMs: 20_000,
    background: true,
    onLine: (l) => lines.push(l),
  });
  expect((await run.done).code).toBe(0);
  expect(lines).toEqual([String(constants.priority.PRIORITY_LOW)]);
});

// Threat 5: ffprobe has no -nostdin, so a closed stdin is what keeps every tool from reading
// input (ADR-482).
it('gives a tool no stdin: its first read is the end', async () => {
  const lines: string[] = [];
  const script =
    "process.stdin.on('data', () => console.log('data')).on('end', () => console.log('end'))";
  const run = runTool(process.execPath, ['-e', script], {
    cwd: tmpdir(),
    env: { ...(process.env as Record<string, string>), ELECTRON_RUN_AS_NODE: '1' },
    signal: new AbortController().signal,
    totalMs: 20_000,
    onLine: (l) => lines.push(l),
  });
  expect((await run.done).code).toBe(0);
  expect(lines).toEqual(['end']);
});
