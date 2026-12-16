// The seek set (testing.md §5; spike S3, ADR-018): 180 s at 48 kHz. At every whole second k
// (1..179) a 60 ms tone burst of 400 + 40·(k mod 90) Hz starts with a sharp onset, so each second
// is identifiable and errors of many seconds are measurable. Under it a high-passed noise bed
// (mostly above 8 kHz), silent for the first 12 s, then changing level every 15 s, makes VBR
// bitrates vary the way music does. Same signal and encodes as spikes/s3/gen.ts.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ffmpeg, hasEncoder } from './ffmpeg';
import { wav } from './wav';

export const SEEK_SECONDS = 180;
const SR = 48000;
const LEVELS = [0.1, 0.02, 0.15, 0.05];

export const burstFreq = (k: number): number => 400 + 40 * (k % 90);

const encodes: [file: string, encoder: string, args: string[]][] = [
  ['seek-cbr.mp3', 'libmp3lame', ['-c:a', 'libmp3lame', '-b:a', '128k']],
  ['seek-vbr-xing.mp3', 'libmp3lame', ['-c:a', 'libmp3lame', '-q:a', '2']],
  ['seek-vbr-noxing.mp3', 'libmp3lame', ['-c:a', 'libmp3lame', '-q:a', '2', '-write_xing', '0']],
  ['seek.m4a', 'aac', ['-c:a', 'aac', '-b:a', '128k']],
  ['seek.opus', 'libopus', ['-c:a', 'libopus']],
  ['seek.flac', 'flac', ['-c:a', 'flac']],
  ['seek.ogg', 'libvorbis', ['-c:a', 'libvorbis', '-q:a', '4']],
];

/** Writes seek.wav (the reference) and its encodes into `dir`; returns the files it could not make. */
export function writeSeekSet(dir: string): string[] {
  const n = SEEK_SECONDS * SR;
  const pcm = new Float32Array(n * 2);
  let seed = 0x5eed;
  const rand = (): number => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32) * 2 - 1;
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const w = rand();
    const hp = (w - prev) / Math.SQRT2 / 0.577; // first difference of white noise: ~unit rms, high
    prev = w;
    const level = t < 12 ? 0 : (LEVELS[Math.floor((t - 12) / 15) % LEVELS.length] ?? 0);
    let v = level * hp;
    const k = Math.floor(t);
    const dt = t - k;
    if (k >= 1 && dt < 0.06)
      v += 0.4 * Math.min(1, (0.06 - dt) / 0.003) * Math.sin(2 * Math.PI * burstFreq(k) * dt);
    pcm[2 * i] = pcm[2 * i + 1] = Math.max(-1, Math.min(1, v));
  }
  const master = join(dir, 'seek.wav');
  writeFileSync(master, wav(pcm, SR, 2));
  const missing: string[] = [];
  for (const [file, encoder, args] of encodes) {
    if (hasEncoder(encoder)) ffmpeg(['-i', master, ...args, join(dir, file)]);
    else missing.push(file);
  }
  return missing;
}
