// The Doctor's ffmpeg runs keep the threat-5 rules (security.md): -nostdin, the protocol
// whitelist and a forced demuxer before the input, and nothing spawned for a file that fails
// the magic-byte check.
import { copyFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ok } from '../../shared/result';
import { remux, remuxArgs, spectrogram, spectrumArgs } from './ffmpeg';

const fixtures = join(import.meta.dirname, '../../../tests/fixtures/generated');

describe("the Doctor's ffmpeg", () => {
  it('passes -nostdin, the protocol whitelist and an explicit demuxer before the input', () => {
    for (const args of [
      remuxArgs('/m/a.mp3', '/w/o.mp3'),
      spectrumArgs('flac', '/m/a.mp3', '/w/o.png', 200_000),
    ]) {
      const input = args.indexOf('-i');
      expect(args[0]).toBe('-nostdin');
      expect(args.slice(0, input)).toEqual(
        expect.arrayContaining(['-protocol_whitelist', 'file,pipe', '-f']),
      );
      expect(args[input + 1]).toBe('/m/a.mp3');
    }
  });

  it('refuses a playlist posing as audio without resolving ffmpeg', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nusic-doctor-ffmpeg-'));
    copyFileSync(join(fixtures, 'hostile', 'playlist-as-audio.mp3'), join(root, 'p.mp3'));
    const resolve = vi.fn(() => Promise.resolve(ok('/nowhere/ffmpeg')));
    const deps = { tools: { resolve }, userData: root };
    const target = { path: join(root, 'p.mp3'), root };
    const signal = new AbortController().signal;
    expect((await remux(deps, target, join(root, 'o.mp3'), signal)).ok).toBe(false);
    expect((await spectrogram(deps, target, join(root, 'o.png'), null, signal)).ok).toBe(false);
    expect(resolve).not.toHaveBeenCalled();
  });
});
