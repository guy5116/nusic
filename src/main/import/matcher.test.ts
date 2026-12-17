// The matching engine's rules (matching.md, phase-3 §3.2 exit criteria): normalization that reads
// only brackets and dash suffixes, scoring renormalized over what both sides know, the
// corroboration rule, hard and soft variant rules, different scripts, channel trust, the query
// order and its stopping rule, with every trap title of matching.md §7. fast-check covers the
// normalization and scoring invariants.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ImportItem } from '../../shared/playlist-import';
import { err, ok, type Result } from '../../shared/result';
import type { Found } from '../downloads/candidates';
import { parseTitle } from './match';
import {
  classify,
  distrustOf,
  matchItem,
  queriesFor,
  score,
  sourceOf,
  THRESHOLDS,
  WEIGHTS,
  type Scored,
} from './matcher';

const item = (
  title: string,
  artists: string[],
  seconds: number | null = 200,
  more: Partial<ImportItem> = {},
): ImportItem => ({
  title,
  artists,
  album: null,
  durationMs: seconds === null ? null : seconds * 1000,
  isrc: null,
  mbid: null,
  location: null,
  ...more,
});
let n = 0;
/** An art track by default: YouTube Music's own upload of a song. */
const found = (title: string, o: Partial<Found> = {}): Found => ({
  id: `vid${String(n++).padStart(8, '0')}`,
  title,
  channel: null,
  channelId: null,
  durationS: 200,
  artTrack: true,
  artists: [],
  tail: null,
  verified: false,
  thumbnail: null,
  ...o,
});
const video = (title: string, channel: string, o: Partial<Found> = {}): Found =>
  found(title, { artTrack: false, channel, ...o });
const scored = (i: ImportItem, f: Found, o: Parameters<typeof score>[2] = {}): Scored =>
  score(sourceOf(i), f, o);
const verdict = (i: ImportItem, f: Found, o: Parameters<typeof score>[2] = {}) =>
  classify(scored(i, f, o), THRESHOLDS);
const part = (s: Scored, c: string) => s.explain.parts.find((p) => p.c === c);

describe('normalization (matching.md §2)', () => {
  it('reads variant markers only in brackets and dash suffixes', () => {
    expect(parseTitle('Dancing with Myself')).toMatchObject({
      base: 'dancing with myself',
      variants: [],
      featured: [],
    });
    expect(parseTitle('Live and Let Die').variants).toEqual([]);
    expect(parseTitle('Live Forever').variants).toEqual([]);
    expect(parseTitle('Song (Live)')).toMatchObject({ base: 'song', variants: ['live'] });
    expect(parseTitle('Song - Live at the Hall').variants).toEqual(['live']);
    expect(parseTitle('Song [Acoustic Version]').variants).toEqual(['acoustic', 'version']);
    expect(parseTitle('Song (slowed + reverb)').variants).toEqual(['slowed', 'reverb']);
    expect(parseTitle('Song (Sped Up)').variants).toEqual(['sped up']);
    expect(parseTitle('Song (Radio Edit)').variants).toEqual(['edit']);
    expect(parseTitle('Song (Remix)').variants).toEqual(['remix']);
  });

  it('drops noise, with or without a year, and keeps other segments out of the base', () => {
    for (const t of [
      'Song (Official Video)',
      'Song [Official Music Video] [HD]',
      'Song (Lyric Video)',
      'Song (Lyrics)',
      'Song (Audio)',
      'Song (Visualizer)',
      'Song [4K]',
      'Song (MV)',
      'Song (Explicit)',
      'Song (Clean)',
      'Song - Remastered',
      'Song - Remastered 2011',
      'Song (2009 Remaster)',
      'Song (Official Video HD)',
    ])
      expect(parseTitle(t), t).toEqual({ base: 'song', kept: [], variants: [], featured: [] });
    expect(parseTitle('Song (From the Film)')).toMatchObject({
      base: 'song',
      kept: ['from the film'],
    });
  });

  it('moves featured artists out, in brackets, a suffix or a trailing ft.', () => {
    expect(parseTitle('Get Lucky (feat. Pharrell Williams & Nile Rodgers)').featured).toEqual([
      'pharrell williams',
      'nile rodgers',
    ]);
    expect(parseTitle('Song (with Low Tide)').featured).toEqual(['low tide']);
    expect(parseTitle('Song - ft. Marigold').featured).toEqual(['marigold']);
    expect(parseTitle('Song ft. Marigold and Kite Club')).toMatchObject({
      base: 'song',
      featured: ['marigold', 'kite club'],
    });
    // "with" outside brackets is the title's own word.
    expect(parseTitle('Dancing with Myself').featured).toEqual([]);
    // A bracket holding a version and a credit.
    expect(
      parseTitle('Get Lucky (Radio Edit - feat. Pharrell Williams and Nile Rodgers)'),
    ).toMatchObject({
      base: 'get lucky',
      variants: ['edit'],
      featured: ['pharrell williams', 'nile rodgers'],
    });
  });

  it("strips a video's artist prefix only when it names a source artist (§2 step 4)", () => {
    expect(parseTitle('Little Mix - Black Magic (Official Video)', ['Little Mix'])).toMatchObject({
      base: 'black magic',
      variants: [],
    });
    expect(
      parseTitle('Paul McCartney & Wings - Live and Let Die', ['Paul McCartney', 'Wings']),
    ).toMatchObject({ base: 'live and let die', variants: [] });
    // Nobody the source names: the rest is a suffix like any other.
    expect(parseTitle('Some Guy - Live and Let Die', ['Paul McCartney'])).toMatchObject({
      base: 'some guy',
      variants: ['live'],
    });
    expect(parseTitle('Low Tide - Song', 'none').base).toBe('low tide');
  });

  it('folds case, width, diacritics, quotes and dashes', () => {
    expect(parseTitle('ＣＡＦÉ DON’T – Live').base).toBe('cafe dont');
    expect(parseTitle('ＣＡＦÉ DON’T – Live').variants).toEqual(['live']);
  });

  it('a title all in brackets is its own words', () => {
    expect(parseTitle('(Intro)').base).toBe('intro');
    expect(parseTitle('[Official Video]').base).toBe('official video');
  });

  const plain = fc
    .array(
      fc.constantFrom('song', 'river', 'live', 'mix', 'with', 'cover', 'die', 'remix', 'é', '7'),
      {
        minLength: 1,
        maxLength: 6,
      },
    )
    .map((ws) => ws.join(' '));
  const noise = fc.constantFrom(
    'Official Video',
    'Official Audio',
    'Lyric Video',
    'HD',
    'Remastered 2011',
    '2009 Remaster',
    'Explicit',
  );

  it('property: a title without brackets or dashes is never read for markers', () => {
    fc.assert(
      fc.property(plain, (t) => {
        const p = parseTitle(t);
        return p.variants.length === 0 && p.featured.length === 0 && p.kept.length === 0;
      }),
    );
  });

  it('property: noise in brackets or after a dash never changes the base', () => {
    fc.assert(
      fc.property(plain, noise, fc.boolean(), (t, x, dash) => {
        const noisy = dash ? `${t} - ${x}` : `${t} (${x})`;
        return parseTitle(noisy).base === parseTitle(t).base;
      }),
    );
  });

  it('property: normalizing twice changes nothing', () => {
    fc.assert(
      fc.property(fc.string(), (t) => {
        const once = parseTitle(t).base;
        return parseTitle(once).base === once || once === '';
      }),
    );
  });
});

describe('scoring (matching.md §4)', () => {
  it('renormalizes over what both sides know: missing data is never a 0 or a 0.5', () => {
    const full = scored(item('Song', ['Low Tide'], 200), found('Song', { artists: ['Low Tide'] }));
    expect(full.explain.parts.map((p) => p.c)).toEqual(['title', 'artist', 'duration', 'source']);
    expect(full.explain.parts.reduce((s, p) => s + p.weight, 0)).toBeCloseTo(1);
    expect(part(full, 'title')?.weight).toBeCloseTo(0.35 / 0.95);
    expect(full.score).toBeCloseTo(1);

    // No length in a text import: duration is left out, and the rest still sums to 1.
    const noLength = scored(
      item('Song', ['Low Tide'], null),
      found('Song', { artists: ['Low Tide'] }),
    );
    expect(noLength.explain.parts.map((p) => p.c)).toEqual(['title', 'artist', 'source']);
    expect(noLength.score).toBeCloseTo(1);
    expect(part(noLength, 'title')?.weight).toBeCloseTo(0.35 / 0.7);

    // A candidate with no length is left out the same way.
    expect(
      scored(item('Song', ['Low Tide']), found('Song', { artists: ['Low Tide'], durationS: null }))
        .score,
    ).toBeCloseTo(1);
  });

  it('weighs an album only when both sides have one', () => {
    const withAlbum = item('Song', ['Low Tide'], 200, { album: 'Silver Rivers' });
    const s = score(sourceOf(withAlbum), {
      ...found('Song', { artists: ['Low Tide'] }),
      album: 'Gold',
    });
    expect(part(s, 'album')?.weight).toBeCloseTo(0.05);
    expect(s.score).toBeLessThan(1);
    expect(
      part(scored(withAlbum, found('Song', { artists: ['Low Tide'] })), 'album'),
    ).toBeUndefined();
  });

  it('scores the length in steps, and rejects past 20 s', () => {
    const at = (d: number) =>
      part(
        scored(item('Song', ['Low Tide'], 200), found('Song', { durationS: 200 + d })),
        'duration',
      );
    expect([2, -2, 5, 10, 20].map((d) => at(d)?.value)).toEqual([1, 1, 0.85, 0.5, 0.15]);
    expect(at(-3)?.note).toBe('-3');
    expect(
      scored(item('Song', ['Low Tide'], 200), found('Song', { durationS: 221 })).explain.rejected,
    ).toBe('duration');
  });

  it('scores the source: an art track, the artist’s verified channel, anything else', () => {
    const i = item('Song', ['Low Tide']);
    expect(part(scored(i, found('Song')), 'source')?.value).toBe(1);
    expect(
      part(scored(i, video('Song', 'Low Tide - Topic', { verified: true })), 'source')?.value,
    ).toBe(0.7);
    expect(part(scored(i, video('Song', 'LowTideVEVO', { verified: true })), 'source')?.value).toBe(
      0.7,
    );
    expect(part(scored(i, video('Song', 'Low Tide')), 'source')?.value).toBe(0.3);
    expect(part(scored(i, video('Song', 'Lyrics Hub', { verified: true })), 'source')?.value).toBe(
      0.3,
    );
  });

  it("compares an art track's last credit by prefix: it runs into the album", () => {
    const s = scored(
      item('Song', ['Nile Rodgers']),
      found('Song', { artists: ['Daft Punk'], tail: 'Nile Rodgers Random Access Memories ℗ 2013' }),
    );
    expect(part(s, 'artist')).toMatchObject({ value: 1, note: 'Nile Rodgers' });
  });

  it('subtracts 0.25 once for versions on one side, and rejects the hard ones', () => {
    const i = item('Song', ['Low Tide']);
    const live = scored(i, found('Song (Live)', { artists: ['Low Tide'] }));
    expect(live.score).toBeCloseTo(0.75);
    expect(live.explain.variants).toEqual([{ marker: 'live', side: 'candidate' }]);
    expect(scored(i, found('Song (Live) [Remix]', { artists: ['Low Tide'] })).score).toBeCloseTo(
      0.75,
    );
    // The source's own version on both sides costs nothing.
    expect(
      scored(item('Song (Live)', ['Low Tide']), found('Song - Live', { artists: ['Low Tide'] }))
        .score,
    ).toBeCloseTo(1);
    for (const hard of ['Cover', 'Karaoke Version', 'Nightcore', '8D Audio', 'Sped Up', 'Slowed'])
      expect(scored(i, found(`Song (${hard})`, { artists: ['Low Tide'] })).score, hard).toBe(0);
    // A source that is itself a cover isn't matched to the original either.
    expect(
      scored(item('Song (Cover)', ['Low Tide']), found('Song', { artists: ['Low Tide'] })).explain
        .rejected,
    ).toBe('cover');
  });

  it('distrusts a channel the user keeps rejecting, never above what the parts give', () => {
    expect([0, 1, 2, 3, 4, 9].map((r) => distrustOf({ accepted: 0, rejected: r }))).toEqual([
      0, 0, 0.05, 0.1, 0.15, 0.15,
    ]);
    expect(distrustOf({ accepted: 5, rejected: 3 })).toBe(0);
    expect(distrustOf(undefined)).toBe(0);
    const i = item('Song', ['Low Tide']);
    const f = found('Song', { artists: ['Low Tide'] });
    expect(scored(i, f, { distrust: 0.15 }).score).toBeCloseTo(0.85);
  });

  const side = fc.record({
    title: fc.constantFrom('Song', 'Song (Live)', 'Other Song', 'Song (Karaoke)', 'Song - Remix'),
    artist: fc.constantFrom('Low Tide', 'Kite Club', 'Little Mix'),
    seconds: fc.option(fc.integer({ min: 60, max: 400 }), { nil: null }),
  });
  const cand = fc.record({
    title: fc.constantFrom(
      'Song',
      'Song (Live)',
      'Song (Official Video)',
      'Another',
      'Song (Cover)',
    ),
    artist: fc.constantFrom('Low Tide', 'Kite Club', 'Someone'),
    seconds: fc.option(fc.integer({ min: 60, max: 400 }), { nil: null }),
    artTrack: fc.boolean(),
    verified: fc.boolean(),
  });
  const pair = (
    s: { title: string; artist: string; seconds: number | null },
    c: {
      title: string;
      artist: string;
      seconds: number | null;
      artTrack: boolean;
      verified: boolean;
    },
  ) => ({
    i: item(s.title, [s.artist], s.seconds),
    f: found(c.title, {
      artTrack: c.artTrack,
      artists: c.artTrack ? [c.artist] : [],
      channel: c.artist,
      verified: c.verified,
      durationS: c.seconds,
    }),
  });

  it('property: a score is in [0, 1], and the weights it used sum to 1', () => {
    fc.assert(
      fc.property(side, cand, fc.double({ min: 0, max: 0.15, noNaN: true }), (s, c, d) => {
        const { i, f } = pair(s, c);
        const r = scored(i, f, { distrust: d });
        const total = r.explain.parts.reduce((x, p) => x + p.weight, 0);
        return r.score >= 0 && r.score <= 1 && Math.abs(total - 1) < 1e-9;
      }),
    );
  });

  it('property: trust only ever lowers a score, and a closer length never lowers it', () => {
    fc.assert(
      fc.property(side, cand, fc.integer({ min: 0, max: 30 }), (s, c, gap) => {
        const { i, f } = pair({ ...s, seconds: 200 }, c);
        const near = scored(i, { ...f, durationS: 200 + gap });
        const far = scored(i, { ...f, durationS: 200 + gap + 3 });
        return (
          scored(i, f, { distrust: 0.1 }).score <= scored(i, f).score && near.score >= far.score
        );
      }),
    );
  });

  it('property: leaving a component out equals scoring it at the weighted mean of the rest', () => {
    // Renormalization: the known parts decide, in proportion to their weights.
    fc.assert(
      fc.property(side, cand, (s, c) => {
        const { i, f } = pair({ ...s, seconds: null }, c);
        const r = scored(i, f);
        if (r.explain.rejected || r.explain.variants.length > 0) return true;
        const sum = r.explain.parts.reduce((x, p) => x + WEIGHTS[p.c] * p.value, 0);
        const w = r.explain.parts.reduce((x, p) => x + WEIGHTS[p.c], 0);
        return Math.abs(r.score - sum / w) < 1e-9;
      }),
    );
  });
});

describe('classification (matching.md §5) and the traps of §7', () => {
  it('needs a corroborating signal for auto: length within 5 s, an ISRC-led hit, or the album', () => {
    const i = item('Song', ['Low Tide'], 200);
    expect(verdict(i, found('Song', { artists: ['Low Tide'] }))).toBe('auto');
    // 0.87 with the length 8 s off: high, but uncorroborated.
    const off = scored(i, found('Song', { artists: ['Low Tide'], durationS: 208 }));
    expect(off.score).toBeGreaterThanOrEqual(0.86);
    expect(off.explain.corroborated).toBeNull();
    expect(classify(off, THRESHOLDS)).toBe('review');
    expect(
      verdict(i, found('Song', { artists: ['Low Tide'], durationS: 208 }), { isrcLed: true }),
    ).toBe('auto');
    const album = item('Song', ['Low Tide'], null, { album: 'Silver Rivers' });
    expect(
      classify(
        score(sourceOf(album), {
          ...found('Song', { artists: ['Low Tide'] }),
          album: 'Silver Rivers',
        }),
        THRESHOLDS,
      ),
    ).toBe('auto');
  });

  it('a text-only item with no length or album is review, never auto', () => {
    const i = item('Song', ['Low Tide'], null);
    const s = scored(i, found('Song', { artists: ['Low Tide'] }));
    expect(s.score).toBeCloseTo(1);
    expect(classify(s, THRESHOLDS)).toBe('review');
  });

  it('"Dancing with Myself", "Live and Let Die" and "Live Forever" match their own uploads', () => {
    expect(
      verdict(
        item('Dancing with Myself', ['Billy Idol'], 290),
        found('Dancing With Myself', { artists: ['Billy Idol'], durationS: 291 }),
      ),
    ).toBe('auto');
    expect(
      verdict(
        item('Live and Let Die', ['Paul McCartney', 'Wings'], 192),
        video('Paul McCartney & Wings - Live And Let Die (Official Video)', 'PAULMCCARTNEYVEVO', {
          verified: true,
          durationS: 193,
        }),
      ),
    ).toBe('auto');
    expect(
      verdict(
        item('Live Forever', ['Oasis'], 276),
        found('Live Forever', { artists: ['Oasis'], durationS: 277 }),
      ),
    ).toBe('auto');
    // …and their markers stay in the base: a live upload of them is still one-sided "live".
    expect(
      scored(
        item('Live Forever', ['Oasis'], 276),
        found('Live Forever (Live)', { artists: ['Oasis'], durationS: 280 }),
      ).explain.variants,
    ).toEqual([{ marker: 'live', side: 'candidate' }]);
  });

  it('artist "Little Mix" is a name, not a mix', () => {
    const i = item('Black Magic', ['Little Mix'], 211);
    const s = scored(
      i,
      video('Little Mix - Black Magic (Official Video)', 'LittleMixVEVO', {
        verified: true,
        durationS: 212,
      }),
    );
    expect(s.explain.variants).toEqual([]);
    expect(classify(s, THRESHOLDS)).toBe('auto');
    expect(sourceOf(i).variants).toEqual([]);
  });

  it('a studio track beats its live, acoustic, sped-up and karaoke uploads', () => {
    const i = item('Song', ['Low Tide'], 200);
    const studio = scored(i, found('Song', { artists: ['Low Tide'], durationS: 201 }));
    const versions = [
      'Song (Live)',
      'Song (Acoustic)',
      'Song (Sped Up)',
      'Song (Karaoke Version)',
    ].map((t) => scored(i, found(t, { artists: ['Low Tide'], durationS: 201 })));
    expect(versions.map((v) => classify(v, THRESHOLDS))).toEqual([
      'review',
      'review',
      'not_found',
      'not_found',
    ]);
    for (const v of versions) expect(v.score).toBeLessThan(studio.score);
    expect(classify(studio, THRESHOLDS)).toBe('auto');
  });

  it('the same title by two different artists is never auto', () => {
    const i = item('Paper Orbit', ['Little Mix'], 200);
    const other = scored(i, found('Paper Orbit', { artists: ['Dune Sisters'], durationS: 200 }));
    expect(classify(other, THRESHOLDS)).not.toBe('auto');
    expect(verdict(i, found('Paper Orbit', { artists: ['Little Mix'], durationS: 200 }))).toBe(
      'auto',
    );
    // …nor a candidate whose artist can't be read: no credits, no channel.
    const unread = scored(i, found('Paper Orbit', { durationS: 200 }));
    expect(unread.score).toBeCloseTo(1);
    expect(part(unread, 'artist')).toBeUndefined();
    expect(classify(unread, THRESHOLDS)).toBe('review');
    expect(verdict(i, video('Paper Orbit', '', { durationS: 200 }))).toBe('review');
  });

  it('another part, a reprise or a re-recording is a different recording', () => {
    const i = item('Song', ['Low Tide'], 200);
    for (const t of ['Song (Part 2)', 'Song (Re-Recorded)', 'Song - BBC Session', 'Song (Reprise)'])
      expect(verdict(i, found(t, { artists: ['Low Tide'], durationS: 201 })), t).toBe('review');
    expect(
      verdict(
        item('Song (Part 1)', ['Low Tide'], 200),
        found('Song (Part 2)', { artists: ['Low Tide'] }),
      ),
    ).toBe('review');
    // The same qualifier on both sides costs nothing.
    expect(
      verdict(
        item('Song - From "The Film"', ['Low Tide'], 200),
        found('Song (From "The Film")', { artists: ['Low Tide'] }),
      ),
    ).toBe('auto');
  });

  it('a remaster 3 seconds longer is still auto', () => {
    const s = scored(
      item('Golden River', ['Low Tide'], 200),
      found('Golden River - Remastered 2011', { artists: ['Low Tide'], durationS: 203 }),
    );
    expect(part(s, 'duration')).toMatchObject({ value: 0.85, note: '+3' });
    expect(s.explain.corroborated).toBe('duration');
    expect(classify(s, THRESHOLDS)).toBe('auto');
  });

  it('a romanized source against a native-script candidate is scored without the title', () => {
    const i = item('Idol', ['YOASOBI'], 213);
    const s = scored(i, found('アイドル', { artists: ['YOASOBI'], durationS: 213 }));
    expect(s.explain.scripts).toBe(true);
    expect(part(s, 'title')).toBeUndefined();
    expect(classify(s, THRESHOLDS)).toBe('auto');
    // Only the length vouches for it: without one, or 8 s off, it waits for review.
    expect(
      verdict(item('Idol', ['YOASOBI'], null), found('アイドル', { artists: ['YOASOBI'] })),
    ).toBe('review');
    expect(
      verdict(i, found('アイドル', { artists: ['YOASOBI'], durationS: 221 }), { isrcLed: true }),
    ).toBe('review');
    // Mixed scripts that share one are compared as titles.
    expect(
      scored(item('アイドル', ['YOASOBI'], 213), found('アイドル', { artists: ['YOASOBI'] }))
        .explain.scripts,
    ).toBe(false);
  });

  it('nothing scored, or a hard reject on top, is not found', () => {
    expect(classify(undefined, THRESHOLDS)).toBe('not_found');
    expect(
      verdict(item('Song', ['Low Tide']), found('Song (Nightcore)', { artists: ['Low Tide'] })),
    ).toBe('not_found');
    expect(verdict(item('Song', ['Low Tide']), video('Something Else', 'Random Uploads'))).toBe(
      'not_found',
    );
  });

  it('follows the thresholds it is given', () => {
    const s = scored(
      item('Song', ['Low Tide'], 200),
      found('Song (Live)', { artists: ['Low Tide'] }),
    );
    expect(classify(s, THRESHOLDS)).toBe('review');
    expect(classify(s, { auto: 0.7, review: 0.5 })).toBe('auto');
    expect(classify(s, { auto: 0.9, review: 0.8 })).toBe('not_found');
  });
});

describe('queries (matching.md §3)', () => {
  it('asks the ISRC first, then artist and title with the hint, then every artist, then the album', () => {
    const i = item('Get Lucky (feat. Pharrell Williams) - Radio Edit', ['Daft Punk'], 248, {
      isrc: 'USQX91300108',
      album: 'Random Access Memories',
    });
    expect(queriesFor(i)).toEqual([
      { kind: 'isrc', text: '"USQX91300108"' },
      { kind: 'hinted', text: 'Daft Punk get lucky radio edit "provided to youtube by"' },
      { kind: 'artists', text: 'get lucky radio edit Daft Punk pharrell williams' },
      { kind: 'album', text: 'get lucky radio edit Random Access Memories' },
    ]);
    expect(queriesFor(i, false)[1]?.text).toBe('Daft Punk get lucky radio edit');
    expect(queriesFor(item('Song', ['A & B'])).map((q) => q.kind)).toEqual(['hinted', 'artists']);
  });

  /** A search that answers from a table and records what it was asked. */
  const table = (pages: Record<string, Found[]>) => {
    const asked: string[] = [];
    const search = (q: string): Promise<Result<Found[]>> => {
      asked.push(q);
      return Promise.resolve(ok(pages[q] ?? []));
    };
    return { asked, search };
  };
  const full = item('Song', ['Low Tide'], 200, { isrc: 'ZZNUS2600001', album: 'Silver Rivers' });
  const [q0, q1, q2, q3] = queriesFor(full).map((q) => q.text);

  it('stops at the first search with a candidate at the auto threshold', async () => {
    const t = table({ [q0 ?? '']: [found('Song', { artists: ['Low Tide'] })] });
    const r = await matchItem(full, t.search, { thresholds: THRESHOLDS });
    expect(r.ok && r.value).toMatchObject({ verdict: 'auto', searches: 1 });
    expect(t.asked).toEqual([q0]);
    expect(r.ok && r.value.candidates[0]?.explain.query).toBe(q0);
  });

  it('runs Q2 only when Q1 found nothing reaching review, and at most three searches', async () => {
    const review = table({ [q1 ?? '']: [found('Song (Live)', { artists: ['Low Tide'] })] });
    const r1 = await matchItem(full, review.search, { thresholds: THRESHOLDS });
    expect(r1.ok && r1.value.verdict).toBe('review');
    expect(review.asked).toEqual([q0, q1]);

    const none = table({});
    const r2 = await matchItem(full, none.search, { thresholds: THRESHOLDS });
    expect(r2.ok && r2.value).toMatchObject({ verdict: 'not_found', searches: 3 });
    expect(none.asked).toEqual([q0, q1, q2]);

    // Without an ISRC, Q3 fits in the three.
    const noIsrc = { ...full, isrc: null };
    const third = table({});
    await matchItem(noIsrc, third.search, { thresholds: THRESHOLDS });
    expect(third.asked).toEqual(queriesFor(noIsrc).map((q) => q.text));
    expect(third.asked[2]).toBe(q3);
  });

  it('scores each video once: an ISRC-led hit stays one', async () => {
    const off = found('Song', { artists: ['Low Tide'], durationS: 230 - 22 }); // 8 s off
    const t = table({ [q0 ?? '']: [off], [q1 ?? '']: [off] });
    const r = await matchItem(full, t.search, { thresholds: THRESHOLDS });
    expect(r.ok && r.value.verdict).toBe('auto');
    expect(r.ok && r.value.candidates[0]?.explain.corroborated).toBe('isrc');
  });

  it('prefers what would be accepted over a higher uncorroborated score', async () => {
    const noLength = found('Song', { artists: ['Low Tide'], durationS: null }); // 1.0, uncorroborated
    const near = found('Song', { artists: ['Low Tide'], durationS: 204 }); // 0.96, length agrees
    const t = table({ [q1 ?? '']: [noLength, near] });
    const r = await matchItem({ ...full, isrc: null }, t.search, { thresholds: THRESHOLDS });
    expect(r.ok && r.value.candidates.map((c) => c.found.id)).toEqual([near.id, noLength.id]);
    expect(r.ok && r.value.verdict).toBe('auto');
  });

  it('applies channel trust by channel ID', async () => {
    const f = video('Song (Official Audio)', 'Low Tide', {
      channelId: 'UCdistrusted',
      verified: true,
      artTrack: false,
    });
    const t = table({ [q1 ?? '']: [f] });
    const r = await matchItem({ ...full, isrc: null }, t.search, {
      thresholds: THRESHOLDS,
      distrust: (id) => (id === 'UCdistrusted' ? 0.15 : 0),
    });
    expect(r.ok && r.value.candidates[0]?.explain.distrust).toBe(0.15);
  });

  it('searches nothing for an entry without an artist, and passes a failed search on', async () => {
    const t = table({});
    expect(await matchItem(item('Intro', []), t.search, { thresholds: THRESHOLDS })).toEqual(
      ok({ verdict: 'not_found', candidates: [], searches: 0 }),
    );
    expect(t.asked).toEqual([]);
    const failed = await matchItem(full, () => Promise.resolve(err('RATE_LIMITED')), {
      thresholds: THRESHOLDS,
    });
    expect(failed.ok ? null : failed.error.code).toBe('RATE_LIMITED');
  });
});
