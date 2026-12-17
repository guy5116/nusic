// `npm run test:net` (opt-in, real network): the scrobbling services' sign-in contracts (rule 9,
// ADR-301). Without credentials only the refusals are checked: a made-up ListenBrainz token and a
// made-up Last.fm key. With the maintainer's own credentials in the environment the sign-in calls
// are checked too; nothing is ever scrobbled, so no account's history changes.
//   NUSIC_TEST_LISTENBRAINZ_TOKEN   a ListenBrainz user token
//   NUSIC_TEST_LASTFM_KEY, NUSIC_TEST_LASTFM_SECRET   a Last.fm API account's key and secret
import { expect, it } from 'vitest';
import { createNetClient } from '../../src/main/net/client';
import { getToken } from '../../src/main/scrobble/lastfm';
import { validateToken } from '../../src/main/scrobble/listenbrainz';
import { transport } from './transport';

const http = createNetClient({ transport, isOffline: () => false });
const env = process.env;

it('ListenBrainz refuses a made-up token as invalid', async () => {
  const r = await validateToken(http, '00000000-0000-4000-8000-000000000000');
  expect(r).toMatchObject({ ok: false, error: { code: 'SCROBBLE_BAD_TOKEN' } });
});

it.skipIf(!env.NUSIC_TEST_LISTENBRAINZ_TOKEN)(
  'ListenBrainz names the user of a real token',
  async () => {
    const r = await validateToken(http, env.NUSIC_TEST_LISTENBRAINZ_TOKEN ?? '');
    expect(r.ok && r.value.length > 0).toBe(true);
  },
);

it('Last.fm refuses a made-up API key', async () => {
  const r = await getToken(http, { apiKey: '0'.repeat(32), secret: '0'.repeat(32) });
  expect(r).toMatchObject({ ok: false, error: { code: 'SCROBBLE_BAD_KEY' } });
});

it.skipIf(!env.NUSIC_TEST_LASTFM_KEY || !env.NUSIC_TEST_LASTFM_SECRET)(
  'Last.fm takes the signature of a real key and secret',
  async () => {
    const r = await getToken(http, {
      apiKey: env.NUSIC_TEST_LASTFM_KEY ?? '',
      secret: env.NUSIC_TEST_LASTFM_SECRET ?? '',
    });
    expect(r.ok && r.value.length > 0).toBe(true);
  },
);
