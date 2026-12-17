// ListenBrainz (services.md; API checked against listenbrainz.readthedocs.io core.html, json.html
// and api/index.html on 2026-12-17, ADR-301). The user's token goes in `Authorization: Token`,
// never in a URL. Listens are `import`ed in batches; `listened_at` is when playback started.
import { z } from 'zod';
import { APP_NAME } from '../../shared/constants';
import { LISTS_MAX, MBID, type ParsedList } from '../../shared/playlist-import';
import { err, ok, type AppError, type Result } from '../../shared/result';
import { tagText } from '../../shared/sanitize';
import type { Scrobble } from '../../shared/scrobble';
import type { ListenBrainzPlaylist } from '../../shared/sources';
import { jspfList } from '../import/formats';
import { APP_VERSION } from '../flavor';
import type { NetClient, NetError } from '../net/client';
import { failed, post, type SendOutcome } from './send';

export const LISTENBRAINZ_API = 'https://api.listenbrainz.org/1';
/** The API takes 1,000 listens a request; 100 keeps a request small. */
export const LISTENBRAINZ_BATCH = 100;

/** `GET /1/validate-token`: 200 whether or not the token is valid. */
export const ValidateSchema = z.object({
  valid: z.boolean(),
  user_name: z.string().max(200).optional(),
});

/** One listen as `submit-listens` takes it. Keys without data are left out, as the docs ask. */
export function listenOf(s: Scrobble): Record<string, unknown> {
  const info: Record<string, unknown> = {
    // "Don't include a version number" in these two; they have fields of their own.
    media_player: APP_NAME,
    media_player_version: APP_VERSION,
    submission_client: APP_NAME,
    submission_client_version: APP_VERSION,
    duration_ms: s.durationMs,
  };
  if (s.trackNo !== null) info.tracknumber = s.trackNo;
  if (s.mbid !== null) info.recording_mbid = s.mbid;
  if (s.isrc !== null) info.isrc = s.isrc;
  return {
    listened_at: Math.floor(s.at / 1000),
    track_metadata: {
      artist_name: s.artist,
      track_name: s.title,
      ...(s.album === null ? {} : { release_name: s.album }),
      additional_info: info,
    },
  };
}

const auth = (token: string): Record<string, string> => ({ authorization: `Token ${token}` });

/** Submits listens: `single` for one, `import` for several. */
export async function submitListens(
  http: Pick<NetClient, 'request'>,
  token: string,
  scrobbles: readonly Scrobble[],
): Promise<SendOutcome> {
  const r = await post(http, {
    url: `${LISTENBRAINZ_API}/submit-listens`,
    purpose: 'listenbrainz',
    headers: { ...auth(token), 'content-type': 'application/json' },
    body: JSON.stringify({
      listen_type: scrobbles.length === 1 ? 'single' : 'import',
      payload: scrobbles.map(listenOf),
    }),
  });
  // 200 means "listen(s) accepted"; the body says `{"status": "ok"}`.
  return r.ok ? { kind: 'sent', retry: [] } : failed(r.error);
}

/** The token's user name, or an error: `SCROBBLE_BAD_TOKEN` when ListenBrainz says it's invalid. */
export async function validateToken(
  http: Pick<NetClient, 'json'>,
  token: string,
): Promise<Result<string>> {
  const r = await http.json(
    {
      url: `${LISTENBRAINZ_API}/validate-token`,
      purpose: 'listenbrainz',
      headers: auth(token),
      timeoutMs: 20_000,
      retries: 1,
      maxBytes: 64 * 1024,
    },
    ValidateSchema,
  );
  if (!r.ok) return err(r.error.code, r.error.messageKey);
  const user = r.value.user_name;
  return r.value.valid && user ? ok(user) : err('SCROBBLE_BAD_TOKEN', 'error.scrobble.badToken');
}

// Playlists, for import (phase-3 §3.5, ADR-193; checked on 2026-12-17 against playlist.html and
// the live API). Lists come without their recordings; each playlist is then read as JSPF. The
// token, sent when listing, shows the user's private playlists too.

/** Playlists asked per page. */
const PLAYLISTS_PAGE = 100;
const ListedSchema = z.object({
  playlists: z.array(
    z
      .object({
        playlist: z.object({
          title: z.string().optional(),
          identifier: z.string(),
          creator: z.string().optional(),
        }),
      })
      .nullable()
      .catch(null),
  ),
  playlist_count: z.number().int().nonnegative().optional(),
});
const PLAYLIST_URL = /\/playlist\/([0-9a-f-]{36})\/?$/u;

/** A failed read as the user should see it. */
export function readError(e: NetError): AppError {
  if (e.code === 'NET_OFFLINE') return { code: e.code, messageKey: e.messageKey };
  if (e.status === 401 || e.status === 403)
    return { code: 'SOURCE_LISTENBRAINZ_TOKEN', messageKey: 'error.sources.listenbrainzToken' };
  if (e.code === 'NET_RATE_LIMITED')
    return { code: 'SOURCE_SLOW', messageKey: 'error.sources.listenbrainzSlow' };
  return { code: 'SOURCE_UNREACHABLE', messageKey: 'error.sources.listenbrainzUnreachable' };
}

/**
 * The user's own playlists (`GET /1/user/{user}/playlists`) and those made for them
 * (`…/playlists/createdfor`), up to LISTS_MAX; `pace` runs before each request.
 */
export async function userPlaylists(
  http: Pick<NetClient, 'json'>,
  token: string,
  user: string,
  pace: () => Promise<void>,
): Promise<Result<ListenBrainzPlaylist[], NetError>> {
  const out: ListenBrainzPlaylist[] = [];
  const seen = new Set<string>();
  for (const createdFor of [false, true]) {
    // Offsets past LISTS_MAX would list nothing kept, whatever playlist_count says.
    for (let offset = 0; out.length < LISTS_MAX && offset < LISTS_MAX; offset += PLAYLISTS_PAGE) {
      await pace();
      const path = `/user/${encodeURIComponent(user)}/playlists${createdFor ? '/createdfor' : ''}`;
      const r = await http.json(
        {
          url: `${LISTENBRAINZ_API}${path}?count=${String(PLAYLISTS_PAGE)}&offset=${String(offset)}`,
          purpose: 'listenbrainz',
          headers: auth(token),
        },
        ListedSchema,
      );
      if (!r.ok) return r;
      for (const e of r.value.playlists) {
        const id = PLAYLIST_URL.exec(e?.playlist.identifier ?? '')?.[1]?.toLowerCase();
        if (!e || !id || !MBID.test(id) || seen.has(id)) continue;
        seen.add(id);
        out.push({
          id,
          name: tagText(e.playlist.title ?? '') || id,
          creator: tagText(e.playlist.creator ?? '', 200) || null,
          createdFor,
        });
      }
      const total = r.value.playlist_count ?? 0;
      if (r.value.playlists.length === 0 || offset + PLAYLISTS_PAGE >= total) break;
    }
  }
  return ok(out.slice(0, LISTS_MAX));
}

/** One playlist's recordings, as JSPF (`GET /1/playlist/{mbid}`); 404 when it is gone or private. */
export async function playlistSongs(
  http: Pick<NetClient, 'json'>,
  token: string,
  id: string,
): Promise<Result<ParsedList, NetError>> {
  if (!MBID.test(id)) return err('NET_BAD_URL', 'error.net.badUrl');
  const r = await http.json(
    {
      url: `${LISTENBRAINZ_API}/playlist/${id}`,
      purpose: 'listenbrainz',
      headers: auth(token),
      maxBytes: 16 * 1024 * 1024,
    },
    z.unknown(),
  );
  if (!r.ok) return r;
  const list = jspfList(r.value);
  return list ? ok(list) : err('NET_BAD_BODY', 'error.net.badBody');
}
