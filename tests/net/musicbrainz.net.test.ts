// `npm run test:net` (opt-in, real network): the MusicBrainz and Cover Art Archive endpoints the
// import's enrichment uses (rule 9), through the net client with a generic User-Agent. Only
// MusicBrainz's CC0 core data is read; for covers only the redirects are followed, never the
// image itself, so no copyrighted bytes are fetched (rule 10).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { caaFront, RECORDING_SEARCH, SearchSchema } from '../../src/main/downloads/musicbrainz';
import { createNetClient } from '../../src/main/net/client';
import { serviceFor } from '../../src/main/net/services';
import { transport } from './transport';

const FIXTURE = fileURLToPath(
  new URL('../fixtures/musicbrainz/recording-maple-leaf-rag.json', import.meta.url),
);
const http = createNetClient({ transport, isOffline: () => false });
const releases: string[] = [];

it('the recording search answers in the shape enrichment reads, as the fixture has it', async () => {
  const query = 'recording:"Maple Leaf Rag" AND artist:"Scott Joplin"';
  const url = `${RECORDING_SEARCH}?${new URLSearchParams({ query, fmt: 'json', limit: '25' }).toString()}`;
  const r = await http.request({ url, purpose: 'musicbrainz', timeoutMs: 20_000 });
  if (!r.ok) throw new Error(r.error.code);
  const raw = JSON.parse(new TextDecoder().decode(r.value.body)) as { recordings: unknown[] };
  // The schema skips what it can't read; here it must read every recording.
  const parsed = SearchSchema.parse(raw).recordings;
  expect(parsed.length).toBe(raw.recordings.length);
  expect(parsed.length).toBeGreaterThan(5);
  const media = parsed.flatMap((x) => x.releases.flatMap((rel) => rel.media ?? []));
  expect(
    media.some((m) => typeof m['track-offset'] === 'number' && (m['track-count'] ?? 0) > 0),
  ).toBe(true);
  expect(parsed.some((x) => typeof x.length === 'number')).toBe(true);
  releases.push(...parsed.flatMap((x) => x.releases.map((rel) => rel.id)));

  const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { recordings: unknown[] };
  expect(SearchSchema.parse(fixture).recordings.length).toBe(fixture.recordings.length);
});

it('a release front redirects through archive.org to a data node the client allows', async () => {
  const hop = async (url: string): Promise<URL | null> => {
    const r = await transport({
      url,
      method: 'GET',
      headers: {},
      signal: AbortSignal.timeout(20_000),
    });
    const to = r.headers.location;
    return r.status >= 300 && r.status < 400 && to ? new URL(to, url) : null;
  };
  // Not every release has a front; the first one that does.
  for (const id of releases.slice(0, 10)) {
    const first = await hop(caaFront(id));
    if (!first) continue;
    const second = await hop(first.href);
    expect(second).not.toBeNull();
    for (const u of [first, second])
      expect(serviceFor(u?.hostname ?? '', 'cover-art')).toBe('coverArtArchive');
    return;
  }
  throw new Error('none of the first ten releases has a front cover');
});
