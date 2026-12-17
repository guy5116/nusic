// Fallback playback (phase-4 §4.4): files Chromium can't decode play from an ffmpeg transcode in
// the app cache, vetted first like the analyzer's input; the cache is LRU-capped.
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { err, ok } from '../../shared/result';
import { testFfmpegDir } from '../../../tests/fixtures/fake-tools/install';
import { createFallback, transcodeArgs } from './fallback';

const ffmpegDir = testFfmpegDir();
const exe = join(ffmpegDir ?? '', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const fixtures = join(import.meta.dirname, '../../../tests/fixtures/generated');

function setup(
  codecs: Record<number, string> = {},
  capBytes = 1 << 30,
  found = true,
  floorBytes = 0,
) {
  const cap = { bytes: capBytes };
  const root = mkdtempSync(join(tmpdir(), 'nusic-fallback-'));
  const dir = join(root, 'cache');
  const resolve = vi.fn(() =>
    Promise.resolve(found ? ok(exe) : err('TOOL_NOT_INSTALLED', 'error.tool.notInstalled')),
  );
  const fallback = createFallback({
    dir,
    userData: root,
    tools: { resolve },
    capBytes: () => cap.bytes,
    floorBytes: () => floorBytes,
    codec: (id) => codecs[id] ?? null,
  });
  const add = (file: string, from = join(fixtures, 'fallback', file)) => {
    copyFileSync(from, join(root, file));
    return { path: join(root, file), root };
  };
  return { root, dir, resolve, fallback, add, cap };
}

const head = (file: string, n = 4) => readFileSync(file).subarray(0, n).toString('latin1');

describe('the transcode command (security.md threat 5)', () => {
  it('reads one audio stream with the extension’s demuxer, from files only', () => {
    const args = transcodeArgs('asf', '/m/a.wma', 'opus', '/c/1.opus.part');
    expect(args[0]).toBe('-nostdin');
    const i = args.indexOf('-i');
    expect(args.slice(i - 2, i + 2)).toEqual(['-f', 'asf', '-i', '/m/a.wma']);
    expect(
      args.slice(args.indexOf('-protocol_whitelist'), args.indexOf('-protocol_whitelist') + 2),
    ).toEqual(['-protocol_whitelist', 'file,pipe']);
    expect(args.slice(args.indexOf('-map'), args.indexOf('-map') + 2)).toEqual(['-map', '0:a:0']);
    expect(args.at(-1)).toBe('/c/1.opus.part');
  });
});

describe.runIf(ffmpegDir)('fallback playback', () => {
  it('plays a format Chromium decodes as it is, without ffmpeg', async () => {
    const t = setup();
    const target = t.add('tone.flac', join(fixtures, 'audio', 'seek.flac'));
    expect(await t.fallback.serve(1, target)).toEqual(target);
    expect(t.resolve).not.toHaveBeenCalled();
  });

  it('transcodes lossless to FLAC and lossy to Opus once, then serves the cache', async () => {
    const t = setup({ 1: 'ALAC' });
    const cases = [
      [1, 'alac.m4a', 'fLaC'],
      [2, 'aiff.aiff', 'fLaC'],
      [3, 'wavpack.wv', 'fLaC'],
      [4, 'wma.wma', 'OggS'],
    ] as const;
    for (const [id, file, magic] of cases) {
      const target = t.add(file);
      const [a, b] = await Promise.all([
        t.fallback.serve(id, target),
        t.fallback.serve(id, target),
      ]);
      expect(a?.root).toBe(t.dir);
      expect(b).toEqual(a);
      expect(head(a?.path ?? '')).toBe(magic);
      // The original is only read.
      expect(readFileSync(target.path)).toEqual(readFileSync(join(fixtures, 'fallback', file)));
    }
    expect(t.resolve).toHaveBeenCalledTimes(4);
    await t.fallback.serve(2, { path: join(t.root, 'aiff.aiff'), root: t.root });
    expect(t.resolve).toHaveBeenCalledTimes(4);
    expect(readdirSync(t.dir).filter((n) => n.endsWith('.part'))).toEqual([]);
  });

  it('an ALAC-free .m4a is no fallback', async () => {
    const t = setup({ 1: 'MPEG-4/AAC' });
    const target = t.add('a.m4a', join(fixtures, 'audio', 'seek.m4a'));
    expect(await t.fallback.serve(1, target)).toEqual(target);
  });

  it('rejects a file whose bytes don’t fit its extension before ffmpeg runs', async () => {
    const t = setup();
    writeFileSync(join(t.root, 'list.wma'), '#EXTM3U\n/etc/passwd\n');
    expect(await t.fallback.serve(1, { path: join(t.root, 'list.wma'), root: t.root })).toBeNull();
    expect(t.resolve).not.toHaveBeenCalled();
    expect(t.fallback.reason(1)).toBe('notice.player.transcodeFailed');
  });

  it('without ffmpeg the track can’t play, and says so', async () => {
    const t = setup({}, 1 << 30, false);
    expect(await t.fallback.serve(1, t.add('aiff.aiff'))).toBeNull();
    expect(t.fallback.reason(1)).toBe('notice.player.needsFfmpeg');
  });

  it('keeps the cache under its cap, least recently played first', async () => {
    const t = setup({}, 250_000);
    const one = await t.fallback.serve(1, t.add('wavpack.wv'));
    const size = statSync(one?.path ?? '').size;
    expect(size).toBeGreaterThan(80_000); // two fit under the cap, three don't
    // Played a minute ago: older than the next one.
    const ago = new Date(Date.now() - 60_000);
    utimesSync(one?.path ?? '', ago, ago);
    const two = await t.fallback.serve(2, t.add('aiff.aiff'));
    const three = await t.fallback.serve(3, t.add('wma.wma'));
    const left = readdirSync(t.dir).map((n) => join(t.dir, n));
    expect(left).toContain(two?.path);
    expect(left).toContain(three?.path);
    expect(left.reduce((n, f) => n + statSync(f).size, 0)).toBeLessThanOrEqual(250_000);
    expect(left).not.toContain(one?.path);
  });

  it('trims the cache at once when its cap is lowered', async () => {
    const t = setup();
    await t.fallback.serve(1, t.add('wavpack.wv'));
    await t.fallback.serve(2, t.add('aiff.aiff'));
    const size = () => readdirSync(t.dir).reduce((n, f) => n + statSync(join(t.dir, f)).size, 0);
    expect(size()).toBeGreaterThan(150_000);
    t.cap.bytes = 150_000;
    t.fallback.trim();
    await expect.poll(size).toBeLessThanOrEqual(150_000);
  });

  it('won’t transcode into the disk’s last free space', async () => {
    const t = setup({}, 1 << 30, true, Number.MAX_SAFE_INTEGER);
    expect(await t.fallback.serve(1, t.add('aiff.aiff'))).toBeNull();
    expect(t.fallback.reason(1)).toBe('notice.player.transcodeNoSpace');
    expect(readdirSync(t.dir)).toEqual([]);
  });

  it('runs two transcodes at once, and the newest waiting one next', async () => {
    const t = setup({ 4: 'ALAC' });
    // Each run holds at the ffmpeg lookup until the test lets it go (here, as not installed).
    type Found = Awaited<ReturnType<typeof t.resolve>>;
    const gates: ((r: Found) => void)[] = [];
    t.resolve.mockImplementation(() => new Promise<Found>((go) => gates.push(go)));
    const gone = err('TOOL_NOT_INSTALLED', 'error.tool.notInstalled');
    const done = new Set<number>();
    const play = (id: number, file: string): void => {
      void t.fallback.serve(id, t.add(file)).then(() => done.add(id));
    };
    const settle = () => new Promise((r) => setTimeout(r, 200)); // vetted, then queued
    play(1, 'aiff.aiff');
    play(2, 'wavpack.wv');
    await vi.waitFor(() => {
      expect(gates).toHaveLength(2);
    });
    play(3, 'wma.wma');
    await settle();
    play(4, 'alac.m4a');
    await settle();
    expect(gates).toHaveLength(2);
    gates[0]?.(gone);
    await vi.waitFor(() => {
      expect(gates).toHaveLength(3);
    });
    gates[2]?.(gone);
    await vi.waitFor(() => {
      expect(done).toContain(4);
    });
    expect(done).not.toContain(3);
    gates[1]?.(gone);
    await vi.waitFor(() => {
      expect(gates).toHaveLength(4);
    });
    gates[3]?.(gone);
    await vi.waitFor(() => {
      expect(done).toContain(3);
    });
  });
});
