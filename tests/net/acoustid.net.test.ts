// `npm run test:net` (opt-in, real network): AcoustID's lookup contract (rule 9, ADR-275). Nusic
// ships no AcoustID key yet (ACOUSTID_KEY is empty, so auto-tag never asks), and no key is ever
// used or committed here: the lookup goes out exactly as `lookUp` builds it, with a made-up key,
// and AcoustID must refuse it as an invalid key, in the JSON error shape, not for a malformed
// request. `lookUp` then gives up quietly.
import { expect, it } from 'vitest';
import { createNetClient, type Transport } from '../../src/main/net/client';
import { lookUp } from '../../src/main/tags/acoustid';
import { transport } from './transport';

/** The answers the client was given, read whole and handed on unchanged. */
const answers: { status: number; body: string }[] = [];
const recording: Transport = async (req) => {
  const res = await transport(req);
  const chunks: Uint8Array[] = [];
  for await (const c of res.body) chunks.push(c);
  const body = Buffer.concat(chunks);
  answers.push({ status: res.status, body: body.toString('utf8') });
  return {
    ...res,
    body: (async function* () {
      await Promise.resolve();
      yield new Uint8Array(body);
    })(),
  };
};
const http = createNetClient({ transport: recording, isOffline: () => false });

it('AcoustID refuses a made-up application key, and lookUp gives up', async () => {
  // A fingerprint in the form ffmpeg's chromaprint muxer prints (base64url).
  const fingerprint = 'AQAAE0mUaEkSRZEGAA'.padEnd(64, 'A');
  expect(await lookUp(http, 'made-up-key', fingerprint, 214_000)).toBeNull();
  expect(answers).toHaveLength(1);
  const [answer] = answers;
  expect(answer?.status).toBeGreaterThanOrEqual(400);
  const body = JSON.parse(answer?.body ?? '') as unknown;
  // AcoustID's error code 4 is "invalid API key".
  expect(body).toMatchObject({ status: 'error', error: { code: 4 } });
});
