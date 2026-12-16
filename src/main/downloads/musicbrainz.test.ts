// MusicBrainz and the Cover Art Archive stubbed at the HTTP client's transport: the client's
// allowlist, redirects and User-Agent run for real. The search answer is a trimmed capture
// (2026-12-16) for Scott Joplin's "Maple Leaf Rag"; MusicBrainz's core data is CC0.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TrackInfo } from '../../shared/naming';
import { createNetClient, USER_AGENT, type Transport, type TransportRequest } from '../net/client';
import { createMusicBrainz } from './musicbrainz';

const SEARCH = readFileSync(
  join(import.meta.dirname, '../../../tests/fixtures/musicbrainz/recording-maple-leaf-rag.json'),
);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9]);
const RELEASE = '2f8d1add-9ade-47a1-aeb2-8ab111e05aca';

const body = (b: Uint8Array): AsyncIterable<Uint8Array> =>
  (async function* () {
    await Promise.resolve();
    yield b;
  })();

function setup(
  answer: (req: TransportRequest) => {
    status: number;
    headers?: Record<string, string>;
    body?: Uint8Array;
  },
) {
  const seen: TransportRequest[] = [];
  let clock = 0;
  const transport: Transport = (req) => {
    seen.push(req);
    const a = answer(req);
    return Promise.resolve({
      status: a.status,
      headers: a.headers ?? {},
      body: body(a.body ?? new Uint8Array()),
    });
  };
  const waits: number[] = [];
  const mb = createMusicBrainz({
    http: createNetClient({ transport, isOffline: () => false, sleep: () => Promise.resolve() }),
    cacheDir: join(mkdtempSync(join(tmpdir(), 'nusic-mb-')), 'caa'),
    now: () => clock,
    sleep: (ms) => {
      waits.push(ms);
      clock += ms;
      return Promise.resolve();
    },
  });
  return { mb, seen, waits };
}

const searching = () => setup(() => ({ status: 200, body: SEARCH }));

const track = (o: Partial<TrackInfo> = {}): TrackInfo => ({
  title: 'Maple Leaf Rag',
  artists: ['Scott Joplin'],
  album: null,
  albumArtists: [],
  track: null,
  trackTotal: null,
  disc: null,
  discTotal: null,
  year: null,
  genres: [],
  ...o,
});

describe('MusicBrainz enrichment', () => {
  it('searches by title and artist, one request a second, with the declared User-Agent', async () => {
    const { mb, seen, waits } = searching();
    await mb.enrich(track(), 190, null);
    await mb.enrich(track({ title: 'Say "hi"' }), 190, null);
    const url = new URL(seen[0]?.url ?? '');
    expect(`${url.origin}${url.pathname}`).toBe('https://musicbrainz.org/ws/2/recording');
    expect(url.searchParams.get('query')).toBe(
      'recording:"Maple Leaf Rag" AND artist:"Scott Joplin"',
    );
    expect(url.searchParams.get('fmt')).toBe('json');
    expect(new URL(seen[1]?.url ?? '').searchParams.get('query')).toContain(
      'recording:"Say \\"hi\\""',
    );
    expect(seen.map((r) => r.headers['user-agent'])).toEqual([USER_AGENT, USER_AGENT]);
    expect(waits).toEqual([1000]);
  });

  it('accepts a recording within 3 s and prefers a plain album to compilations', async () => {
    const r = await searching().mb.enrich(track({ title: 'maple leaf rag' }), 190, null);
    expect(r?.releaseId).toBe('cbb26675-ec45-4f41-af3b-1c17f6f04b6e');
    expect(r?.info).toMatchObject({
      title: 'Maple Leaf Rag',
      artists: ['Scott Joplin'],
      album: 'The Entertainer - The Very Best of Scott Joplin',
      track: 3,
      trackTotal: 67,
      disc: 1,
      discTotal: 1,
    });
  });

  it('among compilations takes the earliest, and keeps the source album when it names one', async () => {
    const { mb } = searching();
    const r = await mb.enrich(track(), 197, null);
    expect(r?.info).toMatchObject({
      album: '100 Years of Jazz: From Ragtime to Avantgarde',
      year: 1999,
      track: 4,
      discTotal: 10,
    });
    const kept = await mb.enrich(track({ album: 'Seen and Heard' }), 197, null);
    expect([kept?.releaseId, kept?.info.album, kept?.info.track]).toEqual([
      RELEASE,
      'Seen and Heard',
      22,
    ]);
    const unknown = await mb.enrich(track({ album: 'Not on MusicBrainz' }), 197, null);
    expect([unknown?.releaseId, unknown?.info.album, unknown?.info.track]).toEqual([
      null,
      'Not on MusicBrainz',
      null,
    ]);
  });

  it('keeps every track of one import on the release chosen first', async () => {
    const { mb } = searching();
    const first = await mb.enrich(track({ album: 'Back to Black' }), 197, 'https://x/list');
    expect(first?.releaseId).toBe('5a199c87-e39e-4b8a-89d8-db774982bf9d');
    const next = await mb.enrich(track(), 197, 'https://x/list');
    expect(next?.releaseId).toBe('5a199c87-e39e-4b8a-89d8-db774982bf9d');
    const other = await mb.enrich(track(), 197, null);
    expect(other?.releaseId).toBe('201e5319-dd14-463d-8ebe-8155ac6ae7b8');
  });

  it('accepts nothing too far off in length, title or artist, or without a duration', async () => {
    const { mb } = searching();
    expect(await mb.enrich(track(), 180, null)).toBeNull();
    expect(await mb.enrich(track({ title: 'The Entertainer' }), 190, null)).toBeNull();
    expect(await mb.enrich(track({ artists: ['Emerson, Lake & Palmer'] }), 190, null)).toBeNull();
    expect(await mb.enrich(track(), null, null)).toBeNull();
  });

  it('accepts nothing when two different songs fit', async () => {
    const json = JSON.parse(SEARCH.toString()) as {
      recordings: { title: string; length: number }[];
    };
    const twin = {
      ...json.recordings[2],
      id: '00000000-0000-4000-8000-000000000000',
      title: 'Maple Leaf Rags',
    };
    const { mb } = setup(() => ({
      status: 200,
      body: Buffer.from(JSON.stringify({ recordings: [...json.recordings, twin] })),
    }));
    expect(await mb.enrich(track(), 190, null)).toBeNull();
  });

  it('gives up quietly when MusicBrainz fails or answers nonsense', async () => {
    expect(await setup(() => ({ status: 404 })).mb.enrich(track(), 190, null)).toBeNull();
    const junk = setup(() => ({ status: 200, body: Buffer.from('{"recordings": [{"id": 1}]}') }));
    expect(await junk.mb.enrich(track(), 190, null)).toBeNull();
  });
});

describe('Cover Art Archive', () => {
  it('follows the redirects to an archive.org data node, then serves the cache', async () => {
    const { mb, seen } = setup((req) => {
      const u = new URL(req.url);
      if (u.hostname === 'coverartarchive.org')
        return {
          status: 307,
          headers: {
            location: `https://archive.org/download/mbid-${RELEASE}/mbid-${RELEASE}-1_thumb1200.jpg`,
          },
        };
      if (u.hostname === 'archive.org')
        return {
          status: 302,
          headers: { location: `https://dn710004.ca.archive.org/0/items/mbid-${RELEASE}/x.jpg` },
        };
      return { status: 200, body: JPEG };
    });
    expect(await mb.cover(RELEASE)).toEqual(Buffer.from(JPEG));
    expect(seen.map((r) => new URL(r.url).hostname)).toEqual([
      'coverartarchive.org',
      'archive.org',
      'dn710004.ca.archive.org',
    ]);
    expect(new URL(seen[0]?.url ?? '').pathname).toBe(`/release/${RELEASE}/front-1200`);
    expect(await mb.cover(RELEASE)).toEqual(Buffer.from(JPEG));
    expect(seen).toHaveLength(3);
  });

  it('refuses a redirect anywhere else, and takes no art for a 404 or a non-image', async () => {
    const away = setup(() => ({
      status: 307,
      headers: { location: 'https://evil.example/x.jpg' },
    }));
    expect(await away.mb.cover(RELEASE)).toBeNull();
    expect(away.seen).toHaveLength(1);
    expect(await setup(() => ({ status: 404 })).mb.cover(RELEASE)).toBeNull();
    expect(
      await setup(() => ({ status: 200, body: Buffer.from('<html>') })).mb.cover(RELEASE),
    ).toBeNull();
    expect(await searching().mb.cover('../../etc/passwd')).toBeNull();
  });
});
