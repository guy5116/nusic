// The analyzer utility (ADR-535): main sends jobs and checks the answers; the utility vets each
// file and runs the tool. Here the utility's side runs in the test's own process, with the same
// messages (structured clones); E2E runs the real utility process.
import { EventEmitter } from 'node:events';
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { sine, wav } from '../../../scripts/lib/wav';
import { testFfmpegDir } from '../../../tests/fixtures/fake-tools/install';
import { analyzerPort } from '../../utility/analyze-core';
import { createAnalyzer, type AnalyzerChild, type AnalyzerMessage } from './analyzer';

const ffmpegDir = testFfmpegDir();
const exe = join(ffmpegDir ?? '', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const fixtures = join(import.meta.dirname, '../../../tests/fixtures/generated');
/** vi.waitFor's 1 s default fails on Windows. */
const waitFor = (fn: () => void): Promise<void> =>
  vi.waitFor(fn, { timeout: 20_000, interval: 50 });

/** A fake utility: records what main sends and answers what the test says. */
function fakeChild() {
  const events = new EventEmitter();
  const sent: AnalyzerMessage[] = [];
  const child: AnalyzerChild & { sent: AnalyzerMessage[]; reply(m: unknown): void } = {
    sent,
    reply: (m) => events.emit('message', m),
    postMessage: (m) => sent.push(m),
    on(event: 'message' | 'exit', listener: (x: never) => void) {
      events.on(event, listener as (x: unknown) => void);
      return events;
    },
    kill() {
      setImmediate(() => events.emit('exit', 0));
      return true;
    },
  };
  return child;
}

/** The real utility side in this process; `pids` sees each tool it starts. */
function inProcess(pids: number[] = []): AnalyzerChild {
  const events = new EventEmitter();
  let alive = true;
  const take = analyzerPort((m) => {
    if ('pid' in m) pids.push(m.pid);
    if (alive) events.emit('message', structuredClone(m));
  });
  return {
    postMessage: (m) => {
      take(structuredClone(m));
    },
    on(event: 'message' | 'exit', listener: (x: never) => void) {
      events.on(event, listener as (x: unknown) => void);
      return events;
    },
    kill() {
      if (alive) {
        alive = false;
        setImmediate(() => events.emit('exit', 0));
      }
      return true;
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

const job = (root: string, file: string) => ({
  exe,
  userData: root,
  path: join(root, file),
  root,
  durationMs: null,
  sampleRate: null,
});

describe.runIf(ffmpegDir)('through the utility', () => {
  const root = mkdtempSync(join(tmpdir(), 'nusic-analyzer-'));
  writeFileSync(join(root, 'tone.wav'), wav(sine(1000, 2, 48_000, 2, 0.1), 48_000, 2));
  copyFileSync(join(fixtures, 'hostile', 'playlist-as-audio.mp3'), join(root, 'playlist.mp3'));

  it('analyzes a file and reads chapters in the utility, one process for both', async () => {
    const spawn = vi.fn(() => inProcess());
    const analyzer = createAnalyzer({ spawn });
    const r = await analyzer.analyze(job(root, 'tone.wav'), new AbortController().signal);
    expect(r.ok && r.value.lufs).toBeCloseTo(-20, 0);
    expect(r.ok && r.value.peaks.length).toBe(20);
    const ffprobe = join(ffmpegDir ?? '', process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
    expect(await analyzer.chapters({ ...job(root, 'tone.wav'), exe: ffprobe })).toEqual({
      ok: true,
      value: [],
    });
    expect(spawn).toHaveBeenCalledTimes(1);
    analyzer.stop();
  });

  it('refuses a playlist posing as audio before any tool starts', async () => {
    const pids: number[] = [];
    const analyzer = createAnalyzer({ spawn: () => inProcess(pids) });
    const r = await analyzer.analyze(job(root, 'playlist.mp3'), new AbortController().signal);
    expect(r).toMatchObject({ ok: false, error: { code: 'ANALYSIS_UNSUPPORTED' } });
    expect(pids).toEqual([]);
    analyzer.stop();
  });

  it('answers a cancel only once ffmpeg has exited, so a hold can replace the file', async () => {
    // Long enough that ffmpeg is still decoding when the cancel arrives.
    writeFileSync(join(root, 'long.wav'), wav(sine(440, 600, 8000, 1, 0.1), 8000, 1));
    const pids: number[] = [];
    const analyzer = createAnalyzer({ spawn: () => inProcess(pids) });
    const ac = new AbortController();
    const run = analyzer.analyze(job(root, 'long.wav'), ac.signal);
    await waitFor(() => {
      expect(pids).toHaveLength(1);
    });
    ac.abort();
    expect(await run).toMatchObject({ ok: false, error: { code: 'CANCELED' } });
    expect(alive(pids[0] ?? 0)).toBe(false);
    analyzer.stop();
  });
});

describe('main checks the utility', () => {
  const target = {
    exe: '/usr/bin/ffmpeg',
    userData: '/u',
    path: '/m/a.mp3',
    root: '/m',
    durationMs: null,
    sampleRate: null,
  };

  it('fails a result that is not an analysis, and ignores messages that are not answers', async () => {
    const child = fakeChild();
    const analyzer = createAnalyzer({ spawn: () => child });
    const run = analyzer.analyze(target, new AbortController().signal);
    const id = child.sent[0]?.id;
    child.reply({ id, pid: -1 });
    child.reply({ id: 'x', result: { ok: true, value: {} } });
    child.reply({ id, result: { ok: false, error: { code: 'rm -rf', messageKey: 'x' } } });
    child.reply({ id, result: { ok: true, value: { lufs: 'loud' } } });
    expect(await run).toMatchObject({ ok: false, error: { code: 'ANALYSIS_FAILED' } });
  });

  it('kills what a dead utility left running; a file in flight twice is failed', async () => {
    const children: ReturnType<typeof fakeChild>[] = [];
    const kill = vi.fn();
    const analyzer = createAnalyzer({
      spawn: () => {
        const c = fakeChild();
        children.push(c);
        return c;
      },
      kill,
    });
    for (const n of [0, 1]) {
      const run = analyzer.analyze(target, new AbortController().signal);
      const c = children[n];
      c?.reply({ id: c.sent[0]?.id, pid: 4242 });
      c?.kill(); // as if it crashed
      const r = await run;
      // The first time it runs again; the second time it is failed.
      expect(r).toMatchObject({ ok: false, error: { code: n ? 'ANALYSIS_FAILED' : 'CANCELED' } });
      expect(kill).toHaveBeenCalledTimes(n + 1);
      expect(kill).toHaveBeenLastCalledWith(4242);
    }
    expect(children).toHaveLength(2);
  });

  it('closes when idle and starts again for the next job', async () => {
    const children: ReturnType<typeof fakeChild>[] = [];
    const analyzer = createAnalyzer({
      spawn: () => {
        const c = fakeChild();
        children.push(c);
        return c;
      },
      idleMs: 10,
    });
    const answer = async (c: ReturnType<typeof fakeChild> | undefined): Promise<void> => {
      await waitFor(() => {
        expect(c?.sent).toHaveLength(1);
      });
      c?.reply({ id: c.sent[0]?.id, result: { ok: true, value: [] } });
    };
    const first = analyzer.chapters(target);
    await answer(children[0]);
    expect(await first).toEqual({ ok: true, value: [] });
    const exited = vi.fn();
    children[0]?.on('exit', exited);
    await waitFor(() => {
      expect(exited).toHaveBeenCalled();
    });
    const second = analyzer.chapters(target);
    await answer(children[1]);
    expect(await second).toEqual({ ok: true, value: [] });
    expect(children).toHaveLength(2);
    analyzer.stop();
  });
});
