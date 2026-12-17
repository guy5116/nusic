// Formats Chromium can't decode (phase-4 §4.4): a 6 s 440 Hz tone with tags in each. Kept out
// of generated/audio, whose sorted order the fixture media resolver depends on.
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ffmpeg, hasEncoder } from './ffmpeg';

const encodes: [file: string, encoder: string, args: string[]][] = [
  ['alac.m4a', 'alac', ['-c:a', 'alac']],
  ['aiff.aiff', 'pcm_s16be', ['-c:a', 'pcm_s16be']],
  ['wma.wma', 'wmav2', ['-c:a', 'wmav2', '-b:a', '128k']],
  ['wavpack.wv', 'wavpack', ['-c:a', 'wavpack']],
];

/** Writes the set into `dir` (emptied first); returns the files it could not make. */
export function writeFallbackSet(dir: string): string[] {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const missing: string[] = [];
  for (const [file, encoder, args] of encodes) {
    if (!hasEncoder(encoder)) {
      missing.push(file);
      continue;
    }
    const title = file.slice(0, file.indexOf('.'));
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=44100:duration=6',
      '-ac',
      '2',
      ...args,
      '-metadata',
      `title=Fallback ${title}`,
      '-metadata',
      'artist=Nusic Fixtures',
      '-metadata',
      'album=Fallback',
      join(dir, file),
    ]);
  }
  return missing;
}
