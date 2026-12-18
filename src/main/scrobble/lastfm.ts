// Last.fm with the user's own API account (services.md; ADR-301). Every call is a signed POST to
// the 2.0 API, so the key, secret-derived signature and session key travel in the body, never in
// a URL. Desktop sign-in: auth.getToken, the user allows access on last.fm in their browser,
// then auth.getSession. last.fm's documentation could not be fetched on 2026-12-17 (HTTP 402);
// this follows its published API as Nusic knew it, and `tests/net/scrobble.net.test.ts` checks
// the signature against the live service with the maintainer's own key (ADR-301).
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { HISTORY_MAX, type HistoryPlay } from '../../shared/history';
import { ITEMS_MAX, MBID, PAGES_MAX, type ImportItem } from '../../shared/playlist-import';
import { err, ok, type Result } from '../../shared/result';
import { tagText } from '../../shared/sanitize';
import type { Scrobble } from '../../shared/scrobble';
import type { NetClient } from '../net/client';
import { failed, later, post, type SendOutcome } from './send';

export const LASTFM_API = 'https://ws.audioscrobbler.com/2.0/';
/** Where the user allows the request token; opened in their browser, not by Nusic. */
export const LASTFM_AUTH = 'https://www.last.fm/api/auth/';
/** track.scrobble takes at most 50 scrobbles a call. */
export const LASTFM_BATCH = 50;

export interface LastfmKey {
  apiKey: string;
  secret: string;
}

/**
 * `api_sig`: every parameter but `format` and `callback`, sorted by name, each name followed by
 * its value, then the shared secret; the MD5 of that as UTF-8, in hex.
 */
export function sign(params: Readonly<Record<string, string>>, secret: string): string {
  const base = Object.keys(params)
    .filter((k) => k !== 'format' && k !== 'callback')
    .sort()
    .map((k) => `${k}${params[k] ?? ''}`)
    .join('');
  return createHash('md5').update(`${base}${secret}`, 'utf8').digest('hex');
}

/** The form body of a signed call. */
export function signedBody(
  method: string,
  params: Readonly<Record<string, string>>,
  key: LastfmKey,
): string {
  const all = { ...params, method, api_key: key.apiKey };
  return new URLSearchParams({ ...all, api_sig: sign(all, key.secret), format: 'json' }).toString();
}

/** Last.fm's error answer. Codes: 4, 9, 10, 13, 14, 15, 26 are about credentials. */
export const ErrorSchema = z.object({ error: z.number().int(), message: z.string().optional() });
const AUTH_ERRORS = new Set([4, 9, 10, 13, 14, 15, 26]);
/** 11 service offline, 16 temporary error, 8 operation failed; 29 is the rate limit. */
const LATER_ERRORS = new Set([8, 11, 16]);

/** An error answer as an outcome. */
export function errorOutcome(code: number): SendOutcome {
  if (AUTH_ERRORS.has(code)) return { kind: 'auth' };
  if (code === 29) return later(true);
  return LATER_ERRORS.has(code) ? later(false) : { kind: 'refused' };
}

const ignored = z.object({ code: z.coerce.number().int() }).optional();
const ScrobbleItem = z.object({ ignoredMessage: ignored });
export const ScrobblesSchema = z.object({
  scrobbles: z.object({
    // One scrobble comes back as an object, several as an array.
    scrobble: z.union([ScrobbleItem, z.array(ScrobbleItem)]),
  }),
});
/** Ignored because the account's daily scrobble limit was reached: send again later. */
const DAILY_LIMIT = 5;

async function call(
  http: Pick<NetClient, 'request'>,
  method: string,
  params: Readonly<Record<string, string>>,
  key: LastfmKey,
  maxBytes?: number,
): Promise<{ ok: true; body: unknown } | { ok: false; outcome: SendOutcome }> {
  const r = await post(http, {
    url: LASTFM_API,
    purpose: 'lastfm',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: signedBody(method, params, key),
    ...(maxBytes === undefined ? {} : { maxBytes }),
  });
  if (!r.ok) return { ok: false, outcome: failed(r.error) };
  const e = ErrorSchema.safeParse(r.body);
  return e.success ? { ok: false, outcome: errorOutcome(e.data.error) } : r;
}

/** track.scrobble's numbered fields for a batch (at most LASTFM_BATCH). */
export function scrobbleParams(batch: readonly Scrobble[]): Record<string, string> {
  const out: Record<string, string> = {};
  batch.forEach((s, i) => {
    const set = (name: string, v: string | number | null): void => {
      if (v !== null) out[`${name}[${String(i)}]`] = String(v);
    };
    set('artist', s.artist);
    set('track', s.title);
    set('timestamp', Math.floor(s.at / 1000));
    set('album', s.album);
    set('albumArtist', s.albumArtist);
    set('duration', Math.round(s.durationMs / 1000));
    set('trackNumber', s.trackNo);
    set('mbid', s.mbid);
  });
  return out;
}

export async function scrobble(
  http: Pick<NetClient, 'request'>,
  key: LastfmKey,
  session: string,
  batch: readonly Scrobble[],
): Promise<SendOutcome> {
  const r = await call(http, 'track.scrobble', { ...scrobbleParams(batch), sk: session }, key);
  if (!r.ok) return r.outcome;
  const parsed = ScrobblesSchema.safeParse(r.body);
  // A 2xx Nusic can't read still means Last.fm took the call.
  if (!parsed.success) return { kind: 'sent', retry: [] };
  const items = [parsed.data.scrobbles.scrobble].flat();
  const retry =
    items.length === batch.length
      ? items.flatMap((it, i) => (it.ignoredMessage?.code === DAILY_LIMIT ? [i] : []))
      : [];
  return { kind: 'sent', retry };
}

const TokenSchema = z.object({ token: z.string().min(1).max(200) });
const SessionSchema = z.object({
  session: z.object({ name: z.string().max(200), key: z.string().min(1).max(200) }),
});

/** A request token for the user to allow; `SCROBBLE_BAD_KEY` when the key or secret is wrong. */
export async function getToken(
  http: Pick<NetClient, 'request'>,
  key: LastfmKey,
): Promise<Result<string>> {
  const r = await call(http, 'auth.getToken', {}, key);
  if (!r.ok) return outcomeError(r.outcome);
  const t = TokenSchema.safeParse(r.body);
  return t.success ? ok(t.data.token) : err('NET_BAD_BODY', 'error.net.badBody');
}

/**
 * The session for an allowed token; `SCROBBLE_NOT_YET` while the user hasn't allowed it (or
 * the token has expired: Last.fm's answer may come without a body to tell them apart).
 */
export async function getSession(
  http: Pick<NetClient, 'request'>,
  key: LastfmKey,
  token: string,
): Promise<Result<{ name: string; key: string }>> {
  const r = await call(http, 'auth.getSession', { token }, key);
  if (!r.ok)
    return r.outcome.kind === 'auth' || r.outcome.kind === 'refused'
      ? err('SCROBBLE_NOT_YET', 'error.scrobble.notYet')
      : outcomeError(r.outcome);
  const s = SessionSchema.safeParse(r.body);
  return s.success ? ok(s.data.session) : err('NET_BAD_BODY', 'error.net.badBody');
}

function outcomeError(o: SendOutcome): Result<never> {
  if (o.kind === 'auth' || o.kind === 'refused')
    return err('SCROBBLE_BAD_KEY', 'error.scrobble.badKey');
  if (o.kind === 'later' && o.offline) return err('NET_OFFLINE', 'error.net.offline');
  return err('NET_FAILED', 'error.scrobble.unreachable');
}

/** The page where the user allows Nusic's request token, for their browser. */
export const authUrl = (apiKey: string, token: string): string =>
  `${LASTFM_AUTH}?${new URLSearchParams({ api_key: apiKey, token }).toString()}`;

// Loved tracks, for import (phase-3 §3.5, ADR-192): `user.getLovedTracks`, newest first, signed
// with the session the Scrobbling page stored, as every other call here.

/** Loved tracks asked per page; a page of 1,000 is about 700 KB. */
export const LOVED_PAGE = 1000;
const LovedTrack = z.object({
  name: z.string().optional(),
  mbid: z.string().optional(),
  artist: z.object({ name: z.string().optional() }).optional(),
});
const LovedSchema = z.object({
  lovedtracks: z.object({
    // One track comes back as an object, several as an array.
    track: z.union([LovedTrack, z.array(LovedTrack.nullable().catch(null))]).optional(),
    '@attr': z.object({ totalPages: z.coerce.number().int().nonnegative() }).optional(),
  }),
});

/** A loved track as an import entry: title, artist and the recording's MBID when it has one. */
function lovedItem(t: z.output<typeof LovedTrack> | null): ImportItem | null {
  const title = tagText(t?.name ?? '');
  if (!title) return null;
  const artist = tagText(t?.artist?.name ?? '');
  const mbid = (t?.mbid ?? '').toLowerCase();
  return {
    title,
    artists: artist ? [artist] : [],
    album: null,
    durationMs: null,
    isrc: null,
    mbid: MBID.test(mbid) ? mbid : null,
    location: null,
  };
}

/**
 * The user's loved tracks, page after page (`pace` runs before each request), up to ITEMS_MAX.
 * `SOURCE_LASTFM_REFUSED` when Last.fm refuses the stored sign-in or the request.
 */
export async function lovedTracks(
  http: Pick<NetClient, 'request'>,
  key: LastfmKey,
  session: string,
  user: string,
  pace: () => Promise<void>,
): Promise<Result<{ items: ImportItem[]; skipped: number }>> {
  const items: ImportItem[] = [];
  let skipped = 0;
  for (let page = 1, pages = 1; page <= pages && items.length < ITEMS_MAX; page++) {
    await pace();
    const params = { user, limit: String(LOVED_PAGE), page: String(page), sk: session };
    const r = await call(http, 'user.getLovedTracks', params, key, 4 * 1024 * 1024);
    if (!r.ok) return readError(r.outcome);
    const p = LovedSchema.safeParse(r.body);
    if (!p.success) return err('NET_BAD_BODY', 'error.net.badBody');
    const tracks = [p.data.lovedtracks.track ?? []].flat();
    if (tracks.length === 0) break;
    for (const t of tracks) {
      const i = lovedItem(t);
      if (i) items.push(i);
      else skipped++;
    }
    pages = Math.min(PAGES_MAX, p.data.lovedtracks['@attr']?.totalPages ?? page);
  }
  return ok({
    items: items.slice(0, ITEMS_MAX),
    skipped: skipped + Math.max(0, items.length - ITEMS_MAX),
  });
}

/** A failed read (loved tracks, scrobbles) as the user should see it. */
function readError(o: SendOutcome): Result<never> {
  if (o.kind === 'auth' || o.kind === 'refused')
    return err('SOURCE_LASTFM_REFUSED', 'error.sources.lastfmRefused');
  if (o.kind === 'later' && o.offline) return err('NET_OFFLINE', 'error.net.offline');
  if (o.kind === 'later' && o.rateLimited) return err('SOURCE_SLOW', 'error.sources.lastfmSlow');
  return err('SOURCE_UNREACHABLE', 'error.sources.lastfmUnreachable');
}

// Scrobbles, for history import (phase-3 §3.7, ADR-454): `user.getRecentTracks`, newest first,
// signed with the Scrobbling page's session like every call here, so a private profile reads too.
// `to` pins the newest end, so a scrobble made while reading doesn't shift the pages.

/** Scrobbles asked per page; Last.fm long answered at most 200 whatever was asked. */
export const RECENT_PAGE = 200;
/** Pages one read requests at most: HISTORY_MAX scrobbles. */
export const RECENT_PAGES_MAX = HISTORY_MAX / RECENT_PAGE;
/** Times a page is asked for, at the same pace, before the read fails. */
const PAGE_TRIES = 3;
const RecentTrack = z.object({
  name: z.string().optional(),
  mbid: z.string().optional(),
  artist: z.object({ '#text': z.string().optional(), name: z.string().optional() }).optional(),
  album: z.object({ '#text': z.string().optional() }).optional(),
  /** Absent on the song playing now, which isn't a scrobble yet. */
  date: z.object({ uts: z.coerce.number().int().nonnegative() }).optional(),
});
const RecentSchema = z.object({
  recenttracks: z.object({
    // One track comes back as an object, several as an array.
    track: z.union([RecentTrack, z.array(RecentTrack.nullable().catch(null))]).optional(),
    '@attr': z.object({ totalPages: z.coerce.number().int().nonnegative() }).optional(),
  }),
});

/** A scrobble as a play: a counted listen of unknown length. */
function scrobbled(t: z.output<typeof RecentTrack>, uts: number): HistoryPlay | null {
  const title = tagText(t.name ?? '');
  if (!title) return null;
  const artist = tagText(t.artist?.['#text'] ?? t.artist?.name ?? '');
  const mbid = (t.mbid ?? '').toLowerCase();
  return {
    at: uts * 1000,
    ms: 0,
    completed: true,
    skipped: false,
    title,
    artists: artist ? [artist] : [],
    album: tagText(t.album?.['#text'] ?? '') || null,
    isrc: null,
    mbid: MBID.test(mbid) ? mbid : null,
  };
}

/**
 * The user's scrobbles after `from` and before `to` (UNIX seconds), newest first, up to
 * HISTORY_MAX; `pace` runs before each request and `progress` after it. Stops with
 * `HISTORY_CANCELED` once `signal` aborts.
 */
export async function recentTracks(
  http: Pick<NetClient, 'request'>,
  key: LastfmKey,
  session: string,
  user: string,
  range: { from: number; to: number },
  pace: () => Promise<void>,
  progress: (page: number, pages: number) => void,
  signal: AbortSignal,
): Promise<Result<{ plays: HistoryPlay[]; skipped: number }>> {
  const plays: HistoryPlay[] = [];
  let skipped = 0;
  for (let page = 1, pages = 1; page <= pages && plays.length < HISTORY_MAX; page++) {
    const params = {
      user,
      limit: String(RECENT_PAGE),
      page: String(page),
      ...(range.from > 0 ? { from: String(range.from) } : {}),
      to: String(range.to),
      sk: session,
    };
    // A read changes nothing, so a server error, or an empty page before the last, is asked again.
    let data: z.output<typeof RecentSchema> | null = null;
    let failure: Result<never> = err('SOURCE_UNREACHABLE', 'error.sources.lastfmUnreachable');
    for (let tries = 0; tries < PAGE_TRIES && !data; tries++) {
      await pace();
      if (signal.aborted) return err('HISTORY_CANCELED', 'notice.history.canceled');
      const r = await call(http, 'user.getRecentTracks', params, key, 4 * 1024 * 1024);
      if (!r.ok) {
        const o = r.outcome;
        failure = readError(o);
        if (o.kind === 'later' && !o.offline && !o.rateLimited) continue;
        return failure;
      }
      const p = RecentSchema.safeParse(r.body);
      if (!p.success) return err('NET_BAD_BODY', 'error.net.badBody');
      if (page >= pages || [p.data.recenttracks.track ?? []].flat().length > 0) data = p.data;
    }
    if (!data) return failure;
    const tracks = [data.recenttracks.track ?? []].flat();
    for (const t of tracks) {
      if (t && !t.date) continue; // playing now
      const x = t?.date ? scrobbled(t, t.date.uts) : null;
      if (x) plays.push(x);
      else skipped++;
    }
    pages = Math.min(RECENT_PAGES_MAX, data.recenttracks['@attr']?.totalPages ?? page);
    progress(page, pages);
    if (tracks.length === 0) break;
  }
  return ok({
    plays: plays.slice(0, HISTORY_MAX),
    skipped: skipped + Math.max(0, plays.length - HISTORY_MAX),
  });
}
