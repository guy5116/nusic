// Spike S3 fixtures: npx tsx spikes/s3/gen.ts → spikes/s3/out/fixtures/
// "long.*": 180 s at 48 kHz. At every whole second k (1..179) a 60 ms tone burst starts with a sharp
// onset; its frequency 400 + 40·(k mod 90) Hz identifies k, so seek errors of many seconds are
// measurable. A high-passed noise bed whose level changes every 15 s (silent for the first 12 s)
// makes VBR bitrates vary like real music. "clicks*": copies of the repo's 10 s fixtures plus a WAV
// reference made with the same filter graph.
import { copyFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ffmpeg } from '../../scripts/lib/ffmpeg';
import { wav } from '../../scripts/lib/wav';

const SR = 48000;
const SECONDS = 180;
const out = join(import.meta.dirname, 'out/fixtures');
const repoAudio = join(import.meta.dirname, '../../tests/fixtures/generated/audio');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const burstFreq = (k: number): number => 400 + 40 * (k % 90);
const LEVELS = [0.1, 0.02, 0.15, 0.05];

const n = SECONDS * SR;
const pcm = new Float32Array(n * 2);
let seed = 0x5eed;
const rand = (): number => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32) * 2 - 1;
let prev = 0;
for (let i = 0; i < n; i++) {
  const t = i / SR;
  const w = rand();
  const hp = (w - prev) / Math.SQRT2 / 0.577; // first difference of white noise, ~unit rms, mostly > 8 kHz
  prev = w;
  const level = t < 12 ? 0 : (LEVELS[Math.floor((t - 12) / 15) % LEVELS.length] ?? 0);
  let v = level * hp;
  const k = Math.floor(t);
  const dt = t - k;
  if (k >= 1 && dt < 0.06) v += 0.4 * Math.min(1, (0.06 - dt) / 0.003) * Math.sin(2 * Math.PI * burstFreq(k) * dt);
  pcm[2 * i] = pcm[2 * i + 1] = Math.max(-1, Math.min(1, v));
}
const master = join(out, 'long.wav');
writeFileSync(master, wav(pcm, SR, 2));

const encodes: [string, string[]][] = [
  ['long-cbr.mp3', ['-c:a', 'libmp3lame', '-b:a', '128k']],
  ['long-vbr-xing.mp3', ['-c:a', 'libmp3lame', '-q:a', '2']],
  ['long-vbr-noxing.mp3', ['-c:a', 'libmp3lame', '-q:a', '2', '-write_xing', '0']],
  ['long.m4a', ['-c:a', 'aac', '-b:a', '128k']],
  ['long.opus', ['-c:a', 'libopus']],
  ['long.flac', ['-c:a', 'flac']],
  ['long.ogg', ['-c:a', 'libvorbis', '-q:a', '4']],
];
for (const [file, args] of encodes) ffmpeg(['-i', master, ...args, join(out, file)]);

for (const f of readdirSync(repoAudio).filter((f) => f.startsWith('clicks')))
  copyFileSync(join(repoAudio, f), join(out, f));
// Same graph as scripts/gen-fixtures.ts, uncompressed, as the 44.1 kHz reference.
ffmpeg([
  '-f',
  'lavfi',
  '-i',
  'aevalsrc=exprs=if(lt(mod(t\\,1)\\,0.01)\\,0.8*sin(2*PI*1000*t)\\,0):duration=10:sample_rate=44100',
  '-ac',
  '2',
  '-c:a',
  'pcm_s16le',
  join(out, 'clicks.wav'),
]);
console.log(readdirSync(out).sort().join('\n'));
