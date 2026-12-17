// The other import sources against fake APIs (phase-3 §3.5, ADR-190 to ADR-196): what each sends,
// where and how often, how its answers become an import draft, and its failures. The fakes are
// tests/fixtures/sources.ts, shaped as the live APIs answered; nothing reaches a real host.
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEEZER_EPISODE_AT,
  DEEZER_ID,
  DEEZER_NULL_AT,
  DEEZER_SONGS,
  deezerAnswer,
  LASTFM,
  lastfmAnswer,
  LB_GONE,
  LB_LISTS,
  LB_TOKEN,
  LB_USER,
  listenbrainzAnswer,
  LOVED,
  LOVED_MBID,
  type Reply,
} from '../../../tests/fixtures/sources';
import { PAGES_MAX, type ApiFormat } from '../../shared/playlist-import';
import type { RefList } from '../import/sessions';
import { createNetClient, type TransportRequest } from '../net/client';
import { sign } from '../scrobble/lastfm';
import { createSources, SPACING_MS, type Sources } from './service';

interface Sent {
  at: number;
  method: string;
  url: URL;
  headers: Record<string, string>;
  form: URLSearchParams;
}

describe('other import sources', () => {
  let clock: number;
  let offline: boolean;
  let sent: Sent[];
  let route: (s: Sent) => Reply;
  let notices: string[];
  let params: unknown[];
  let drafts: { format: ApiFormat; source: string; lists: RefList[] }[];
  let lastfm: typeof LASTFM | null;
  let lb: { token: string; user: string } | null;
  let src: Sources;
  /** While set, every answer waits for it. */
  let gate: Promise<void> | null;

  const answer = (s: Sent): Reply =>
    s.url.host === 'api.deezer.com'
      ? deezerAnswer(s.url)
      : s.url.host === 'ws.audioscrobbler.com'
        ? lastfmAnswer(s.form)
        : listenbrainzAnswer(s.url, s.headers.authorization);

  beforeEach(() => {
    clock = 1_000_000;
    offline = false;
    sent = [];
    route = answer;
    notices = [];
    params = [];
    drafts = [];
    lastfm = { ...LASTFM };
    lb = { token: LB_TOKEN, user: LB_USER };
    gate = null;
    const http = createNetClient({
      transport: async (req: TransportRequest) => {
        const s: Sent = {
          at: clock,
          method: req.method,
          url: new URL(req.url),
          headers: req.headers,
          form: new URLSearchParams(req.body ? new TextDecoder().decode(req.body) : ''),
        };
        sent.push(s);
        if (gate) await gate;
        const r = route(s);
        return {
          status: r.status,
          headers: { 'content-type': 'application/json' },
          body: (async function* () {
            await Promise.resolve();
            if (r.body !== undefined) yield new TextEncoder().encode(JSON.stringify(r.body));
          })(),
        };
      },
      isOffline: () => offline,
      sleep: () => Promise.resolve(),
      now: () => clock,
    });
    src = createSources({
      http,
      lastfm: () => lastfm,
      listenbrainz: () => lb,
      notify: (n) => {
        notices.push(n.messageKey);
        params.push(n.params);
      },
      draft: (format, source, lists) => drafts.push({ format, source, lists }),
      now: () => clock,
      sleep: (ms) => {
        clock += ms;
        return Promise.resolve();
      },
    });
  });

  /** No two requests closer than a second apart (services.md). */
  const paced = (): void => {
    for (let i = 1; i < sent.length; i++)
      expect((sent[i]?.at ?? 0) - (sent[i - 1]?.at ?? 0)).toBeGreaterThanOrEqual(SPACING_MS);
  };

  describe('Deezer', () => {
    it('reads a public playlist page by page into a draft, from a link or its number', async () => {
      for (const link of [
        `https://www.deezer.com/fr/playlist/${DEEZER_ID}?utm_source=share`,
        `deezer.com/playlist/${DEEZER_ID}`.replace(/^/u, 'https://'),
        DEEZER_ID,
      ])
        expect(await src.deezer(link)).toEqual({ ok: true, value: {} });
      expect(drafts).toHaveLength(3);
      const [d] = drafts;
      expect(d?.format).toBe('deezer');
      expect(d?.source).toBe('Night Owl');
      const [list] = d?.lists ?? [];
      expect(list?.name).toBe('Late Night Drive');
      expect(list?.ref).toBe(`deezer:playlist:${DEEZER_ID}`);
      // The episode and the unreadable entry are left out and counted; the order is Deezer's.
      const kept = DEEZER_SONGS.filter((_, i) => i !== DEEZER_EPISODE_AT && i !== DEEZER_NULL_AT);
      expect(list?.skipped).toBe(2);
      expect(list?.items.map((i) => i.title)).toEqual(kept.map((x) => x.title));
      expect(list?.items[0]).toEqual({
        title: kept[0]?.title,
        artists: [kept[0]?.artist],
        album: kept[0]?.album,
        durationMs: Math.round((kept[0]?.durationMs ?? 0) / 1000) * 1000,
        isrc: kept[0]?.isrc,
        mbid: null,
        location: null,
      });
      // Each read: the playlist, then pages of 1,000 by index. GETs only, nothing to identify
      // the user, a second apart.
      const first = sent.slice(0, 3).map((s) => `${s.method} ${s.url.pathname}${s.url.search}`);
      expect(first).toEqual([
        `GET /playlist/${DEEZER_ID}`,
        `GET /playlist/${DEEZER_ID}/tracks?index=0&limit=1000`,
        `GET /playlist/${DEEZER_ID}/tracks?index=1000&limit=1000`,
      ]);
      expect(sent.every((s) => s.url.origin === 'https://api.deezer.com')).toBe(true);
      expect(sent.every((s) => s.headers.authorization === undefined)).toBe(true);
      paced();
    });

    it('refuses anything but a deezer.com playlist link before sending anything', async () => {
      for (const link of [
        'https://deezer.page.link/abcdef',
        'https://link.deezer.com/s/30abc',
        `https://www.deezer.com/album/${DEEZER_ID}`,
        `https://www.deezer.com.evil.example/playlist/${DEEZER_ID}`,
        `https://user:pw@www.deezer.com/playlist/${DEEZER_ID}`,
        `ftp://www.deezer.com/playlist/${DEEZER_ID}`,
        'not a link',
      ])
        expect(await src.deezer(link)).toMatchObject({ error: { code: 'SOURCE_DEEZER_LINK' } });
      expect(sent).toEqual([]);
      expect(notices.every((n) => n === 'error.sources.deezerLink')).toBe(true);
    });

    it('tells a private or missing playlist, the quota and offline mode apart', async () => {
      expect(await src.deezer('42')).toMatchObject({ error: { code: 'SOURCE_DEEZER_MISSING' } });
      route = (s) =>
        s.url.pathname.endsWith('/tracks')
          ? {
              status: 200,
              body: { error: { type: 'Exception', message: 'Quota limit exceeded', code: 4 } },
            }
          : answer(s);
      expect(await src.deezer(DEEZER_ID)).toMatchObject({ error: { code: 'SOURCE_SLOW' } });
      offline = true;
      expect(await src.deezer(DEEZER_ID)).toMatchObject({ error: { code: 'NET_OFFLINE' } });
      expect(notices).toEqual([
        'error.sources.deezerMissing',
        'error.sources.deezerSlow',
        'error.net.offline',
      ]);
      expect(drafts).toEqual([]);
    });

    it('reads one playlist at a time across the sources', async () => {
      let open = (): void => undefined;
      gate = new Promise((r) => (open = r));
      const first = src.deezer(DEEZER_ID);
      expect(await src.lastfmLoved()).toMatchObject({ error: { code: 'SOURCE_BUSY' } });
      open();
      gate = null;
      expect(await first).toEqual({ ok: true, value: {} });
    });

    it('stops at the page cap however many pages Deezer promises', async () => {
      route = (s) =>
        s.url.pathname.endsWith('/tracks')
          ? { status: 200, body: { data: [null], total: 1e9 } }
          : answer(s);
      await src.deezer(DEEZER_ID);
      expect(sent).toHaveLength(1 + PAGES_MAX);
    });

    it('keeps a second between requests from two sources at once', async () => {
      await Promise.all([src.deezer(DEEZER_ID), src.listenbrainzPlaylists()]);
      expect(sent.map((s) => s.url.host).sort()).toEqual([
        'api.deezer.com',
        'api.deezer.com',
        'api.deezer.com',
        'api.listenbrainz.org',
        'api.listenbrainz.org',
      ]);
      paced();
    });
  });

  describe('Last.fm loved tracks', () => {
    it('reads them with the Scrobbling page’s connection, signed, page by page', async () => {
      expect(await src.lastfmLoved()).toEqual({ ok: true, value: {} });
      const [d] = drafts;
      expect(d?.format).toBe('lastfm');
      expect(d?.source).toBe(LASTFM.user);
      const [list] = d?.lists ?? [];
      expect(list?.name).toBe('Loved on Last.fm');
      expect(list?.ref).toBe(`lastfm:user:${LASTFM.user}:loved`);
      expect(list?.items.map((i) => i.title)).toEqual(LOVED.map((x) => x.title));
      expect(list?.items[0]).toMatchObject({ artists: [LOVED[0]?.artist], mbid: LOVED_MBID });
      expect(list?.items[1]?.mbid).toBeNull();
      // Two pages (the second one track, sent as an object), each a signed POST: the key, the
      // session and the signature travel in the body, never in the URL.
      expect(sent.map((s) => [s.method, s.form.get('page')])).toEqual([
        ['POST', '1'],
        ['POST', '2'],
      ]);
      for (const s of sent) {
        expect(s.url.href).toBe('https://ws.audioscrobbler.com/2.0/');
        expect(s.form.get('user')).toBe(LASTFM.user);
        const params = Object.fromEntries(
          [...s.form].filter(([k]) => k !== 'api_sig' && k !== 'format'),
        );
        expect(s.form.get('api_sig')).toBe(sign(params, LASTFM.secret));
      }
      paced();
    });

    it('asks to connect first, and says when Last.fm refuses the stored sign-in', async () => {
      lastfm = null;
      expect(await src.lastfmLoved()).toMatchObject({ error: { code: 'SOURCE_NOT_CONNECTED' } });
      expect(sent).toEqual([]);
      lastfm = { ...LASTFM, session: 'd'.repeat(32) };
      expect(await src.lastfmLoved()).toMatchObject({ error: { code: 'SOURCE_LASTFM_REFUSED' } });
      expect(notices).toEqual(['error.sources.lastfmNotConnected', 'error.sources.lastfmRefused']);
      expect(drafts).toEqual([]);
    });

    it('makes no draft when nothing is loved', async () => {
      route = () => ({
        status: 200,
        body: { lovedtracks: { track: [], '@attr': { totalPages: '0', total: '0' } } },
      });
      expect(await src.lastfmLoved()).toMatchObject({ error: { code: 'SOURCE_EMPTY' } });
      expect(drafts).toEqual([]);
    });

    it('stops at the page cap however many pages Last.fm promises', async () => {
      route = () => ({
        status: 200,
        body: {
          lovedtracks: {
            track: { name: '', artist: { name: '' } },
            '@attr': { totalPages: '1000000000' },
          },
        },
      });
      await src.lastfmLoved();
      expect(sent).toHaveLength(PAGES_MAX);
    });
  });

  describe('ListenBrainz playlists', () => {
    it('lists the user’s own playlists and those made for them, with the token', async () => {
      const r = await src.listenbrainzPlaylists();
      expect(r).toEqual({
        ok: true,
        value: {
          playlists: LB_LISTS.map((l) => ({
            id: l.id,
            name: l.title,
            creator: l.creator,
            createdFor: l.createdFor,
          })),
        },
      });
      expect(sent.map((s) => `${s.url.pathname}${s.url.search}`)).toEqual([
        '/1/user/night%20owl/playlists?count=100&offset=0',
        '/1/user/night%20owl/playlists/createdfor?count=100&offset=0',
      ]);
      expect(sent.every((s) => s.headers.authorization === `Token ${LB_TOKEN}`)).toBe(true);
      expect(sent.every((s) => !s.url.href.includes(LB_TOKEN))).toBe(true);
      paced();
    });

    it('reads the chosen playlists as JSPF into one draft; a gone one is named', async () => {
      const [rainy, gone, jams] = LB_LISTS;
      const ids = [rainy?.id ?? '', gone?.id ?? '', jams?.id ?? ''];
      expect(await src.listenbrainz(ids)).toEqual({ ok: true, value: {} });
      const [d] = drafts;
      expect(d?.format).toBe('listenbrainz');
      expect(d?.source).toBe(LB_USER);
      expect(d?.lists.map((l) => [l.name, l.ref, l.items.length])).toEqual([
        [rainy?.title, `listenbrainz:playlist:${rainy?.id ?? ''}`, rainy?.songs.length],
        [jams?.title, `listenbrainz:playlist:${jams?.id ?? ''}`, jams?.songs.length],
      ]);
      expect(d?.lists[0]?.items[1]).toEqual({
        title: rainy?.songs[1]?.title,
        artists: [rainy?.songs[1]?.artist],
        album: rainy?.songs[1]?.album,
        durationMs: rainy?.songs[1]?.durationMs,
        isrc: null,
        mbid: '00000000-0000-4000-8000-000000000001',
        location: null,
      });
      expect(notices).toEqual(['notice.sources.gone']);
      expect(sent.map((s) => s.url.pathname)).toEqual(ids.map((id) => `/1/playlist/${id}`));
      expect(LB_GONE).toBe(gone?.id);
      paced();
    });

    it('says when the token is refused or the account isn’t connected', async () => {
      lb = { token: '00000000-0000-4000-8000-000000000000', user: LB_USER };
      expect(await src.listenbrainzPlaylists()).toMatchObject({
        error: { code: 'SOURCE_LISTENBRAINZ_TOKEN', messageKey: 'error.sources.listenbrainzToken' },
      });
      expect(await src.listenbrainz([LB_LISTS[0]?.id ?? ''])).toMatchObject({
        error: { code: 'SOURCE_LISTENBRAINZ_TOKEN' },
      });
      lb = null;
      expect(await src.listenbrainzPlaylists()).toMatchObject({
        error: { code: 'SOURCE_NOT_CONNECTED' },
      });
      // The listing's errors show on the card; a read's are told as a notice too.
      expect(notices).toEqual(['error.sources.listenbrainzToken']);
      expect(drafts).toEqual([]);
    });

    it('stops reading once the draft is full and names the rest from the listing', async () => {
      // Lists of 10,000 songs (one list's most): ten fill the draft's 100,000, the eleventh is
      // read and doesn't fit, the twelfth (a listed one) isn't read at all.
      const big = (title: string): Reply => ({
        status: 200,
        body: {
          playlist: { title, track: Array.from({ length: 10_000 }, () => ({ title: 'x' })) },
        },
      });
      await src.listenbrainzPlaylists();
      sent = [];
      route = (s) => big(`Read ${s.url.pathname.slice(-2)}`);
      const made = Array.from(
        { length: 11 },
        (_, i) => `00000000-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`,
      );
      const last = LB_LISTS[2];
      expect(await src.listenbrainz([...made, last?.id ?? ''])).toEqual({ ok: true, value: {} });
      expect(sent.map((s) => s.url.pathname)).toEqual(made.map((id) => `/1/playlist/${id}`));
      expect(drafts[0]?.lists).toHaveLength(10);
      expect(notices).toEqual(['notice.spotify.full']);
      expect(params).toEqual([{ count: 2, names: `“Read 10”, “${last?.title ?? ''}”` }]);
    });

    it('lists at most a thousand playlists’ worth of pages', async () => {
      route = () => ({ status: 200, body: { playlists: [], playlist_count: 1e9 } });
      expect(await src.listenbrainzPlaylists()).toEqual({ ok: true, value: { playlists: [] } });
      // Empty pages end each listing at once.
      expect(sent).toHaveLength(2);
      route = () => ({
        status: 200,
        body: { playlists: [{ playlist: { identifier: 'nope' } }], playlist_count: 1e9 },
      });
      sent = [];
      await src.listenbrainzPlaylists();
      expect(sent).toHaveLength(20);
    });
  });
});
