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

  it('fails a result that is not an analysis; a message that is not an answer ends the utility', async () => {
    const children: ReturnType<typeof fakeChild>[] = [];
    const analyzer = createAnalyzer({
      spawn: () => {
        const c = fakeChild();
        children.push(c);
        return c;
      },
      backoffMs: 1,
    });
    const first = analyzer.analyze(target, new AbortController().signal);
    const a = children[0];
    a?.reply({ id: a.sent[0]?.id, result: { ok: true, value: { lufs: 'loud' } } });
    expect(await first).toMatchObject({ ok: false, error: { code: 'ANALYSIS_FAILED' } });
    for (const bad of [
      { id: 0, pid: -1 },
      { id: 'x', result: { ok: true, value: {} } },
      { id: 0, result: { ok: false, error: { code: 'rm -rf', messageKey: 'x' } } },
      { log: 'x'.repeat(5000) },
    ]) {
      const run = analyzer.analyze(target, new AbortController().signal);
      const c = children.at(-1);
      c?.reply(bad);
      // Ended as if it had crashed: the job runs again later.
      expect(await run).toMatchObject({ ok: false, error: { code: 'CANCELED' } });
      expect(children.at(-1)).toBe(c);
      const next = analyzer.analyze(target, new AbortController().signal);
      await waitFor(() => {
        expect(children.at(-1)?.sent).toHaveLength(1);
        expect(children.at(-1)).not.toBe(c);
      });
      const d = children.at(-1);
      d?.reply({ id: d.sent[0]?.id, result: { ok: false, error: { code: 'X', messageKey: 'y' } } });
      expect(await next).toMatchObject({ ok: false, error: { code: 'X' } });
    }
    analyzer.stop();
  });

  it('kills what a dead utility left running before the job settles; alone twice, a file fails', async () => {
    const children: ReturnType<typeof fakeChild>[] = [];
    let killed: () => void = () => undefined;
    const kill = vi.fn(() => new Promise<void>((r) => (killed = r)));
    const analyzer = createAnalyzer({
      spawn: () => {
        const c = fakeChild();
        children.push(c);
        return c;
      },
      kill,
      backoffMs: 1,
    });
    for (const n of [0, 1]) {
      const run = analyzer.analyze(target, new AbortController().signal);
      await waitFor(() => {
        expect(children[n]?.sent).toHaveLength(1);
      });
      const c = children[n];
      c?.reply({ id: c.sent[0]?.id, pid: 4242 });
      c?.kill(); // as if it crashed
      const settled = vi.fn();
      void run.then(settled);
      await waitFor(() => {
        expect(kill).toHaveBeenCalledTimes(n + 1);
      });
      expect(kill).toHaveBeenLastCalledWith(4242);
      await new Promise((r) => setTimeout(r, 20));
      expect(settled).not.toHaveBeenCalled(); // ffmpeg may still hold the file
      killed();
      // The first time it runs again; the second time it is failed.
      expect(await run).toMatchObject({
        ok: false,
        error: { code: n ? 'ANALYSIS_FAILED' : 'CANCELED' },
      });
    }
    expect(children).toHaveLength(2);
    analyzer.stop();
  });

  it('blames no file for a utility that dies before its tool starts, and gives up after five', async () => {
    const children: ReturnType<typeof fakeChild>[] = [];
    const analyzer = createAnalyzer({
      spawn: () => {
        const c = fakeChild();
        children.push(c);
        setImmediate(() => c.kill()); // dies at once
        return c;
      },
      backoffMs: 1,
    });
    const codes: string[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await analyzer.analyze(target, new AbortController().signal);
      codes.push(r.ok ? 'ok' : r.error.code);
    }
    // Never ANALYSIS_FAILED: the files are not at fault. The queue waits on a TOOL_ code.
    expect(codes).toEqual([
      'CANCELED',
      'CANCELED',
      'CANCELED',
      'CANCELED',
      'TOOL_ANALYZER_CRASHED',
      'TOOL_ANALYZER_CRASHED',
    ]);
    expect(children).toHaveLength(5);
    analyzer.stop();
  });

  it("counts a song's chapter read and analysis as one file; after a crash, one job at a time", async () => {
    const children: ReturnType<typeof fakeChild>[] = [];
    const analyzer = createAnalyzer({
      spawn: () => {
        const c = fakeChild();
        children.push(c);
        return c;
      },
      backoffMs: 1,
    });
    const other = { ...target, path: '/m/b.mp3' };
    const runs = [
      analyzer.analyze(target, new AbortController().signal),
      analyzer.chapters(target),
    ];
    const a = children[0];
    for (const m of a?.sent ?? []) a?.reply({ id: m.id, pid: 4000 + m.id });
    a?.kill();
    expect(await Promise.all(runs)).toMatchObject([
      { ok: false, error: { code: 'CANCELED' } },
      { ok: false, error: { code: 'CANCELED' } },
    ]);
    // Two jobs again: only the first is sent until it is answered.
    const again = [
      analyzer.analyze(target, new AbortController().signal),
      analyzer.analyze(other, new AbortController().signal),
    ];
    await waitFor(() => {
      expect(children[1]?.sent).toHaveLength(1);
    });
    const b = children[1];
    b?.reply({ id: b.sent[0]?.id, result: { ok: false, error: { code: 'X', messageKey: 'y' } } });
    await waitFor(() => {
      expect(b?.sent).toHaveLength(2);
    });
    expect(b?.sent[1]).toMatchObject({ path: '/m/b.mp3' });
    // Answered: back to side by side, and a.mp3's earlier crash is forgotten.
    b?.reply({ id: b.sent[1]?.id, result: { ok: false, error: { code: 'X', messageKey: 'y' } } });
    await Promise.all(again);
    const side = [
      analyzer.analyze(target, new AbortController().signal),
      analyzer.analyze(other, new AbortController().signal),
    ];
    await waitFor(() => {
      expect(b?.sent).toHaveLength(4);
    });
    for (const m of b?.sent.slice(2) ?? [])
      b?.reply({ id: m.id, result: { ok: false, error: { code: 'X', messageKey: 'y' } } });
    await Promise.all(side);
    analyzer.stop();
  });

  it('ends a utility that leaves a job unanswered past its limit', async () => {
    const children: ReturnType<typeof fakeChild>[] = [];
    const analyzer = createAnalyzer({
      spawn: () => {
        const c = fakeChild();
        children.push(c);
        return c;
      },
      limitMs: () => 30,
      backoffMs: 1,
    });
    const run = analyzer.analyze(target, new AbortController().signal);
    expect(await run).toMatchObject({ ok: false, error: { code: 'CANCELED' } });
    expect(children).toHaveLength(1);
    analyzer.stop();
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
