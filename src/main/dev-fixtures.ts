// Until the library scanner exists (1.1), non-release builds can serve generated fixtures by ID:
// NUSIC_FIXTURE_DIR=<dir> makes nusic-media://track/N the Nth audio file (sorted) in that folder.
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
