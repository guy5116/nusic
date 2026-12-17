// `npm run test:net` (opt-in, real network): LRCLIB's `/api/get`, which the lyrics panel asks
// (rule 9, ADR-283), through the net client with a generic User-Agent. The song is a
// public-domain hymn ("Amazing Grace", John Newton, 1779), found by `/api/search` first so the
// test doesn't depend on one record's exact signature.
import { expect, it } from 'vitest';
import { z } from 'zod';
import { createLrclib, RecordSchema } from '../../src/main/lyrics/lrclib';
import { createNetClient } from '../../src/main/net/client';
import { transport } from './transport';

const http = createNetClient({ transport, isOffline: () => false });
const lrclib = createLrclib({ http });

it('answers a known song with lyrics, and a made-up one with none', async () => {
  const search = await http.json(
    {
      url: `https://lrclib.net/api/search?${new URLSearchParams({ track_name: 'Amazing Grace' }).toString()}`,
      purpose: 'lyrics',
      timeoutMs: 20_000,
    },
    z.array(z.unknown()),
  );
  if (!search.ok) throw new Error(search.error.code);
  // Every record reads with the schema the app uses.
  const records = search.value.map((r) => RecordSchema.parse(r));
  const found = records.find(
    (r) => r.syncedLyrics && r.artistName && r.trackName && (r.duration ?? 0) > 0,
  );
  expect(found).toBeDefined();
  if (!found) return;

  const got = await lrclib.get({
    title: found.trackName ?? '',
    artist: found.artistName ?? '',
    album: found.albumName ?? null,
    durationMs: (found.duration ?? 0) * 1000,
  });
  if (!got.ok) throw new Error(got.error.code);
  expect(got.value?.synced).toBe(true);
  expect(got.value?.lines.length).toBeGreaterThan(3);

  const none = await lrclib.get({
    title: 'No Such Song Zq9x7',
    artist: 'Nobody Zq9x7',
    album: null,
    durationMs: 61_000,
  });
  expect(none).toEqual({ ok: true, value: null });
});
