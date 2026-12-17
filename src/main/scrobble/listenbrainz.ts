// ListenBrainz (services.md; API checked against listenbrainz.readthedocs.io core.html, json.html
// and api/index.html on 2026-12-17, ADR-301). The user's token goes in `Authorization: Token`,
// never in a URL. Listens are `import`ed in batches; `listened_at` is when playback started.
import { z } from 'zod';
import { APP_NAME } from '../../shared/constants';
import { err, ok, type Result } from '../../shared/result';
import type { Scrobble } from '../../shared/scrobble';
import { APP_VERSION } from '../flavor';
import type { NetClient } from '../net/client';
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
