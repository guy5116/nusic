// AcoustID for auto-tag (ADR-275): unavailable, with its reason, without a key or a Chromaprint
// ffmpeg; never fpcalc; ffmpeg opens the file as analysis does (security.md threat 5).
import { copyFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ffmpegSync, testFfmpegDir } from '../../../tests/fixtures/fake-tools/install';
import { err, ok } from '../../shared/result';
import { createAcoustid, fingerprintArgs } from './acoustid';

const ffmpegDir = testFfmpegDir();
const exe = join(ffmpegDir ?? '', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const audio = join(import.meta.dirname, '../../../tests/fixtures/generated/audio');

const setup = (key: string, found = true) => {
  const resolve = vi.fn(() =>
    Promise.resolve(found ? ok(exe) : err('TOOL_MISSING', 'error.tools.missing')),
  );
  const json = vi.fn(() => Promise.resolve(err('NET_FAILED', 'error.net.failed')));
  const a = createAcoustid({ tools: { resolve }, http: { json }, userData: tmpdir(), key });
  return { a, resolve, json };
};

describe('AcoustID', () => {
  it('is unavailable without a key, and never runs ffmpeg or the network then', async () => {
    const { a, resolve, json } = setup('');
    expect(await a.status()).toBe('no-key');
    const root = mkdtempSync(join(tmpdir(), 'nusic-acoustid-'));
    copyFileSync(join(audio, 'sine.flac'), join(root, 'a.flac'));
    expect(await a.identify({ path: join(root, 'a.flac'), root }, 1000)).toBeNull();
    expect(resolve).not.toHaveBeenCalled();
    expect(json).not.toHaveBeenCalled();
  });

  it('names a missing ffmpeg as the reason', async () => {
    expect(await setup('k', false).a.status()).toBe('no-ffmpeg');
  });

  it.runIf(ffmpegDir)('asks ffmpeg whether it has the chromaprint muxer, once', async () => {
    const { a, resolve } = setup('k');
    const has = /^\s*\S+\s+chromaprint\s/m.test(ffmpegSync(['-hide_banner', '-muxers']));
    expect(await a.status()).toBe(has ? 'ready' : 'no-chromaprint');
    await a.status();
    expect(resolve).toHaveBeenCalledTimes(2); // resolved each time, run once per binary
  });

  it('fingerprints with a forced demuxer and local files only', () => {
    const args = fingerprintArgs('flac', '/m/a.flac');
    expect(args.slice(0, 1)).toEqual(['-nostdin']);
    expect(args.join(' ')).toContain('-protocol_whitelist file,pipe -f flac -i /m/a.flac');
    expect(args.join(' ')).toContain('-f chromaprint -fp_format base64 -');
  });
});
