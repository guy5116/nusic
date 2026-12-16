// Test-only: in non-release builds NUSIC_FIXTURE_DIR=<dir> replaces library lookups, so that
// nusic-media://track/N serves the Nth audio file (sorted) in that folder; the listing is read
// once. Without it, track IDs resolve through the library (index.ts, mediaResolver).
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { MediaResolver } from './security/media-protocol';

export function fixtureResolver(dir: string): MediaResolver {
  let files: string[] | undefined;
  return async (kind, id) => {
    if (kind !== 'track' || !/^\d+$/.test(id)) return null;
    files ??= (await readdir(dir)).filter((f) => /\.(mp3|m4a|opus|ogg|flac|wav)$/i.test(f)).sort();
    const file = files[Number(id) - 1];
    return file ? { path: join(dir, file), root: dir } : null;
  };
}
