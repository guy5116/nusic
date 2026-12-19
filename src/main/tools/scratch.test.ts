// Tools never run in a library folder (security.md §3, ADR-464): analysis, chapters and AcoustID
// run ffmpeg and ffprobe in an app-owned folder under userData, which a running tool can hold
// open (on Windows, lock) without touching the user's music. runTool is replaced to see each run.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { ok } from '../../shared/result';
import { analyzeFile } from '../analysis/analyze';
import { readChapters } from '../analysis/chapters';
import type { runTool } from '../downloads/runner';
import { createAcoustid } from '../tags/acoustid';
import { isInside } from '../util/paths';

const runs = vi.hoisted(() => [] as { args: readonly string[]; cwd: string; tmp?: string }[]);
vi.mock('../downloads/runner', async (original) => ({
  ...(await original<typeof import('../downloads/runner')>()),
  runTool: ((_exe, args, ctx) => {
    runs.push({ args, cwd: ctx.cwd, ...(ctx.env.TMPDIR ? { tmp: ctx.env.TMPDIR } : {}) });
    // `-muxers` answers that it has chromaprint, so AcoustID goes on to fingerprint.
    const muxers = args.includes('-muxers');
    if (muxers) ctx.onLine(' E  chromaprint     Chromaprint', 'out');
    return {
      pid: undefined,
      arm: () => undefined,
      done: Promise.resolve({ code: muxers ? 0 : 1, ending: 'exit' as const }),
    };
  }) satisfies typeof runTool,
}));

it('runs ffmpeg and ffprobe in a folder under userData, never beside the song', async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nusic-scratch-')));
  const music = join(dir, 'Music');
  mkdirSync(music);
  copyFileSync(
    join(import.meta.dirname, '../../../tests/fixtures/generated/audio/sine.flac'),
    join(music, 'a.flac'),
  );
  const userData = join(dir, 'userData');
  const deps = { tools: { resolve: () => Promise.resolve(ok('/usr/bin/ffmpeg')) }, userData };
  const target = { path: join(music, 'a.flac'), root: music };

  await analyzeFile(target, deps, {
    signal: new AbortController().signal,
    durationMs: 1000,
    sampleRate: 44_100,
  });
  await readChapters(target, deps, 1000);
  const acoustid = createAcoustid({
    ...deps,
    http: { json: () => Promise.reject(new Error('no network in this test')) },
    key: 'k',
  });
  await acoustid.identify(target, 1000);

  // Analysis, chapters, AcoustID's muxer check and its fingerprint.
  expect(runs).toHaveLength(4);
  for (const r of runs) {
    expect(existsSync(r.cwd)).toBe(true);
    expect(isInside(realpathSync.native(r.cwd), realpathSync.native(userData))).toBe(true);
    expect(isInside(r.cwd, music) || r.cwd === music).toBe(false);
    expect(r.tmp).toBe(r.cwd);
  }
});
