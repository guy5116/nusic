// Test-only: in non-release builds NUSIC_FIXTURE_DIR=<dir> replaces library lookups, so that
// nusic-media://track/N serves the Nth audio file (sorted) in that folder; the listing is read
// once. Without it, track IDs resolve through the library (index.ts, mediaResolver).
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { ok } from '../shared/result';
import { createNetClient, type NetLogRow } from './net/client';
import type { MediaResolver } from './security/media-protocol';
import type { Installer } from './update-installer';

export function fixtureResolver(dir: string): MediaResolver {
  let files: string[] | undefined;
  return async (kind, id) => {
    if (kind !== 'track' || !/^\d+$/.test(id)) return null;
    files ??= (await readdir(dir)).filter((f) => /\.(mp3|m4a|opus|ogg|flac|wav)$/i.test(f)).sort();
    const file = files[Number(id) - 1];
    return file ? { path: join(dir, file), root: dir } : null;
  };
}

/**
 * Test-only: with NUSIC_TEST_UPDATE=1 in non-release builds, a pretend AppImage install whose
 * GitHub answers v9.9.9 (a scripted transport: nothing leaves the machine) and whose installer
 * "downloads" it in 1.5 s and records the install in `globalThis.updateInstalled`.
 */
export function fakeUpdate(record: (row: NetLogRow) => void, isOffline: () => boolean) {
  const http = createNetClient({
    transport: () =>
      Promise.resolve({
        status: 200,
        headers: {},
        body: Readable.from([Buffer.from('{"tag_name":"v9.9.9"}')]),
      }),
    isOffline,
    record,
  });
  const file = { url: 'Nusic-9.9.9-linux-x86_64.AppImage', sha512: `${'A'.repeat(86)}==`, size: 1 };
  const installer: Installer = {
    info: () => Promise.resolve(ok({ version: '9.9.9', files: [file] })),
    download: async (_tag, _info, progress) => {
      progress(0.4);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return ok(undefined);
    },
    install: () => {
      (globalThis as { updateInstalled?: boolean }).updateInstalled = true;
      return Promise.resolve(true);
    },
  };
  return { http, installer };
}
