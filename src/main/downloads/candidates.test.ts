// Candidate search's parsing and Find music's order, on output captured from yt-dlp 2026.12.12
// (tests/fixtures/fake-tools/scenarios/ok.search, ADR-144) and on matching.md §7's traps.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  artTrackArtists,
  cleanQuery,
  clipSection,
  findQueries,
  parseSearch,
  rank,
  searchArgs,
  pagesByQuery,
  variantsOf,
  type Found,
} from './candidates';
import { normalize } from '../library/text';

const splitPages = (p: readonly unknown[]) => {
  const by = pagesByQuery(p);
  const [h = '', q = ''] = findQueries('daft punk get lucky');
  return { hinted: by.get(normalize(h)) ?? [], plain: by.get(normalize(q)) ?? [] };
};

const pages: unknown[] = readFileSync(
  join(import.meta.dirname, '../../../tests/fixtures/fake-tools/scenarios/ok.search'),
  'utf8',
)
  .split('\n')
  .filter((l) => l.startsWith('out '))
  .map((l) => JSON.parse(l.slice(4)) as unknown);

const found = (o: Partial<Found> & Pick<Found, 'id' | 'title'>): Found => ({
  channel: null,
  channelId: null,
  tail: null,
  durationS: 200,
  artTrack: false,
  artists: [],
  verified: false,
  thumbnail: null,
  ...o,
});

describe('a search', () => {
  it('runs both queries in one process, each a ytsearch10 target after --', () => {
    const args = searchArgs({ cacheDir: '/c' }, findQueries('--exec=x daft punk'));
    const end = args.indexOf('--');
    expect(args.slice(end)).toEqual([
      '--',
      'ytsearch10:--exec=x daft punk "provided to youtube by"',
      'ytsearch10:--exec=x daft punk',
    ]);
    expect(args.slice(0, end)).toEqual([
      '--ignore-config',
      '--no-plugin-dirs',
      '--no-js-runtimes',
      '--cache-dir',
      '/c',
      '--socket-timeout',
      '30',
      '--extractor-args',
      'youtubetab:skip=webpage',
      '--flat-playlist',
      '-J',
    ]);
  });

  it('cleans a query: one line, NFC, no controls, at most 200 characters', () => {
    expect(cleanQuery('  daft\npunk\t get\u0000 lucky  ')).toBe('daft punk get lucky');
    expect(cleanQuery('Beyoncé')).toBe('Beyoncé');
    expect(Array.from(cleanQuery('é'.repeat(300)))).toHaveLength(200);
    expect(cleanQuery(' \n ')).toBe('');
  });

  it('reads every captured entry, and tells art tracks from other uploads', () => {
    const { hinted, plain } = splitPages(pages);
    expect([hinted.length, plain.length]).toEqual([10, 10]);
    // The page order doesn't matter: each page names its query.
    expect(splitPages([...pages].reverse()).hinted.map((f) => f.id)).toEqual(
      hinted.map((f) => f.id),
    );
    expect(hinted.filter((f) => f.artTrack)).toHaveLength(9);
    expect(plain.filter((f) => f.artTrack)).toHaveLength(0);
    // "Provided to YouTube by" in the middle of a description is not an art track.
    expect(hinted.find((f) => f.id === 'A28ho1PZubk')?.artTrack).toBe(false);
    expect(hinted[0]).toMatchObject({
      id: '4D7u5KF7SP8',
      title: 'Get Lucky (feat. Pharrell Williams and Nile Rodgers)',
      channel: 'Daft Punk',
      durationS: 370,
      artTrack: true,
      artists: ['Daft Punk', 'Pharrell Williams'],
      verified: true,
    });
    // The smallest thumbnail at least 300 px wide, from YouTube's image host.
    expect(hinted[0]?.thumbnail).toMatch(/^https:\/\/i\.ytimg\.com\/vi\/4D7u5KF7SP8\//u);
  });

  it('leaves out live and upcoming streams, and entries that are not videos', () => {
    const page = {
      id: 'q',
      entries: [
        { id: 'aaaaaaaaaaa', title: 'Live now', live_status: 'is_live' },
        { id: 'bbbbbbbbbbb', title: 'Soon', live_status: 'is_upcoming' },
        { id: 'UCxxxxxxxxxxxxxxxxxxxxxx', title: 'A channel' },
        { id: 'ccccccccccc', title: 'A song', duration: 'long', live_status: 'not_live' },
      ],
    };
    expect(parseSearch(page)).toEqual([
      expect.objectContaining({ id: 'ccccccccccc', title: 'A song', durationS: null }),
    ]);
    expect(parseSearch({ entries: 'none' })).toEqual([]);
  });
});

it('a preview is 15 seconds from 0:30, or from the start under 45 seconds', () => {
  expect([clipSection(370), clipSection(45), clipSection(44), clipSection(null)]).toEqual([
    '*30-45',
    '*30-45',
    '*0-15',
    '*30-45',
  ]);
});

describe("an art track's artists", () => {
  it('are the whole segments between dots; a cut-off last one is left out', () => {
    expect(
      artTrackArtists(
        'Provided to YouTube by Columbia Get Lucky · Daft Punk · Pharrell Williams · Nile ...',
        'Daft Punk',
      ),
    ).toEqual(['Daft Punk', 'Pharrell Williams']);
  });

  it('with one segment, run into the album: the channel when the segment starts with it', () => {
    const desc =
      'Provided to YouTube by Columbia Bohemian Rhapsody · Queen A Night At The Opera ℗ 2011 Queen';
    expect(artTrackArtists(desc, 'Queen Official')).toEqual(['Queen']);
    expect(artTrackArtists(desc, 'Queen - Topic')).toEqual(['Queen']);
    // "Release - Topic" names no one: the segment up to ℗, album and all.
    expect(
      artTrackArtists(
        'Provided to YouTube by Wagram Get Lucky · Flash Mob Jazz Around The World ℗ Wagram',
        'Release - Topic',
      ),
    ).toEqual(['Flash Mob Jazz Around The World']);
    expect(artTrackArtists('Provided to YouTube by X Song · Someone ...', null)).toEqual([
      'Someone',
    ]);
    expect(artTrackArtists('Provided to YouTube by X Song', null)).toEqual([]);
    // Cut before the first dot: the channel, unless it is "Release - Topic".
    expect(artTrackArtists('Provided to YouTube by X Song', 'Queen - Topic')).toEqual(['Queen']);
    expect(artTrackArtists('Provided to YouTube by X Song', 'Release - Topic')).toEqual([]);
  });
});

describe('variant markers (matching.md §2, §7)', () => {
  it('are read only in brackets and a dash suffix', () => {
    expect(variantsOf('Live and Let Die', true)).toEqual([]);
    expect(variantsOf('Live Forever', true)).toEqual([]);
    expect(variantsOf('Dancing with Myself', true)).toEqual([]);
    expect(variantsOf('Little Mix - Black Magic (Official Video)', false)).toEqual([]);
    expect(variantsOf('Get Lucky (Live)', true)).toEqual(['live']);
    expect(variantsOf('Get Lucky - Acoustic', true)).toEqual(['acoustic']);
    expect(variantsOf('Daft Punk - Get Lucky', true)).toEqual([]);
    expect(variantsOf('Daft Punk - Get Lucky - Live at the Grammys', false)).toEqual(['live']);
    expect(variantsOf('Daft Punk - Get Lucky (slowed + reverb)', false)).toEqual([
      'slowed',
      'reverb',
    ]);
    expect(variantsOf('Song (Radio Edit)', true)).toEqual(['edit']);
    expect(variantsOf('Song (Drumless Edition)', true)).toEqual([]);
  });

  it('are found in a bracket a cut-off title left open', () => {
    expect(
      variantsOf('Get Lucky (Karaoke Instrumental Club Edit Originally Performed…', true),
    ).toEqual(['karaoke', 'edit', 'instrumental']);
  });
});

describe("Find music's order", () => {
  const { hinted, plain } = splitPages(pages);
  const ranked = rank('daft punk get lucky', hinted, plain);

  it('lists each video once: the art tracks first, the song itself on top', () => {
    const ids = ranked.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(20);
    expect(ranked[0]?.id).toBe('4D7u5KF7SP8');
    const firstVideo = ranked.findIndex((c) => !c.artTrack);
    expect(ranked.slice(0, firstVideo).every((c) => c.artTrack)).toBe(true);
  });

  it('puts the artist the query names first, and versions it did not ask for after', () => {
    const at = (id: string): number => ranked.findIndex((c) => c.id === id);
    // Daft Punk's own drumless edition (not a marker) before a tribute band's plain "Get Lucky".
    expect(at('nwWVxPaOdN4')).toBeLessThan(at('-E0cRZkPviY'));
    // The radio edit and the remix are versions: after Daft Punk's plain songs.
    expect(ranked.find((c) => c.id === 'NnC2MtBSdsg')?.variant).toBe(true);
    expect(at('nwWVxPaOdN4')).toBeLessThan(at('NnC2MtBSdsg'));
    // Daft Punk's own channel first among the videos; an extended and an album version last.
    expect(ranked.find((c) => !c.artTrack)?.id).toBe('5NV6Rdv1a3I');
    expect(ranked.slice(-2).map((c) => [c.id, c.variant])).toEqual([
      ['J1oQmd0MwgE', true],
      ['of1XzU7-PHk', true],
    ]);
  });

  it('puts a cover, karaoke, nightcore, 8D, sped-up or slowed version last, songs or not', () => {
    const karaoke = found({ id: 'kkkkkkkkkkk', title: 'Song (Karaoke)', artTrack: true });
    const slowed = found({ id: 'lllllllllll', title: 'X - Song (slowed + reverb)' });
    const video = found({ id: 'vvvvvvvvvvv', title: 'X - Song (Live)' });
    expect(rank('song', [karaoke], [slowed, video]).map((c) => c.id)).toEqual([
      'vvvvvvvvvvv',
      'kkkkkkkkkkk',
      'lllllllllll',
    ]);
  });

  it('keeps a version the query asked for among the plain ones', () => {
    const remix = found({ id: 'rrrrrrrrrrr', title: 'Song (Remix)', artTrack: true });
    const plainSong = found({ id: 'sssssssssss', title: 'Song', artTrack: true });
    expect(rank('song', [remix, plainSong], []).map((c) => [c.id, c.variant])).toEqual([
      ['sssssssssss', false],
      ['rrrrrrrrrrr', true],
    ]);
    expect(rank('song remix', [remix, plainSong], []).map((c) => [c.id, c.variant])).toEqual([
      ['rrrrrrrrrrr', false],
      ['sssssssssss', false],
    ]);
  });

  it("lists the plain search's videos before the hinted search's", () => {
    const a = found({ id: 'aaaaaaaaaaa', title: 'A' });
    const b = found({ id: 'bbbbbbbbbbb', title: 'B' });
    expect(rank('x', [a], [b]).map((c) => c.id)).toEqual(['bbbbbbbbbbb', 'aaaaaaaaaaa']);
  });
});
