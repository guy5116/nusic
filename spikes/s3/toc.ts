// Predicts Chromium's MP3 seek error from the file alone: npx tsx spikes/s3/toc.ts <file.mp3> <t>...
// Model (FFmpeg mp3 demuxer with AVFMT_FLAG_FAST_SEEK, as Chromium sets for MP3): a seek to t jumps
// to Xing TOC entry e = floor(100·t/duration), byte firstFrame + round(toc[e]·bytes/256), syncs to
// the next frame n and labels it e·duration/100. That frame really holds audio from
// (n·1152 − delay)/sr, so currentTime runs ahead of the audio by
// err = e·duration/100 − (n·1152 − delay)/sr until the next seek.
import { readFileSync } from 'node:fs';

const BR = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const SR = [44100, 48000, 32000];

export function mp3SeekModel(buf: Buffer) {
  let p = 0;
  if (buf.toString('latin1', 0, 3) === 'ID3') {
    const size = ((buf[6] ?? 0) << 21) | ((buf[7] ?? 0) << 14) | ((buf[8] ?? 0) << 7) | (buf[9] ?? 0);
    p = 10 + size + ((buf[5] ?? 0) & 0x10 ? 10 : 0);
  }
  const frames: number[] = []; // byte offset of each frame, MPEG-1 Layer III only (what LAME writes)
  let sr = 0;
  while (p + 4 <= buf.length) {
    const b1 = buf[p + 1] ?? 0;
    const b2 = buf[p + 2] ?? 0;
    if (buf[p] !== 0xff || (b1 & 0xfe) !== 0xfa) break;
    sr = SR[(b2 >> 2) & 3] ?? 0;
    frames.push(p);
    p += Math.floor((144000 * (BR[b2 >> 4] ?? 0)) / sr) + ((b2 >> 1) & 1);
  }
  const first = frames[0] ?? 0;
  const mono = ((buf[first + 3] ?? 0) >> 6) === 3;
  const tag = first + 4 + (mono ? 17 : 32);
  const kind = buf.toString('latin1', tag, tag + 4);
  if (kind !== 'Xing' && kind !== 'Info') return { sr, frames: frames.length, toc: null };
  const flags = buf.readUInt32BE(tag + 4);
  let q = tag + 8;
  const nFrames = flags & 1 ? buf.readUInt32BE(q) : frames.length - 1;
  if (flags & 1) q += 4;
  const bytes = flags & 2 ? buf.readUInt32BE(q) : buf.length - first;
  if (flags & 2) q += 4;
  const toc = flags & 4 ? [...buf.subarray(q, q + 100)] : null;
  if (flags & 4) q += 100;
  if (flags & 8) q += 4;
  // LAME extension (LAME or FFmpeg's "Lavc…"): encoder delay is 12 bits at offset 21; decoders add 529
  const encoder = buf.toString('latin1', q, q + 9);
  const delay = /^(LAME|Lavc|Lavf)/.test(encoder) ? (((buf[q + 21] ?? 0) << 4) | ((buf[q + 22] ?? 0) >> 4)) + 529 : 0;
  const audio = frames.slice(1); // the Xing/Info frame carries no audio
  const duration = (nFrames * 1152) / sr;
  const errAt = (t: number): number | null => {
    if (!toc) return null;
    const e = Math.min(99, Math.floor((100 * t) / duration));
    const pos = (audio[0] ?? 0) + Math.round(((toc[e] ?? 0) * bytes) / 256);
    const n = audio.findIndex((f) => f >= pos);
    return (e * duration) / 100 - (n * 1152 - delay) / sr;
  };
  return { sr, frames: audio.length, nFrames, bytes, delay, encoder, kind, duration, toc: !!toc, errAt };
}

if (import.meta.url === `file://${process.argv[1] ?? ''}`) {
  const [file, ...ts] = process.argv.slice(2);
  if (!file) throw new Error('usage: toc.ts <file.mp3> <t>...');
  const m = mp3SeekModel(readFileSync(file));
  const { errAt, ...info } = m as typeof m & { errAt?: (t: number) => number | null };
  console.log(info);
  for (const t of ts.map(Number)) console.log(t, errAt ? ((errAt(t) ?? NaN) * 1000).toFixed(1) : '-');
}
