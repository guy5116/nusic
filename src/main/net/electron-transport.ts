// The production transport: Electron's net.request on Chromium's network stack (ADR-080). It
// uses the system proxy settings and certificate store, and its own in-memory session, so no
// cookies, cache or credentials are kept or shared with the app's windows. Redirects come back
// to the client as responses; Chromium never follows one by itself.
import { on } from 'node:events';
import { Readable } from 'node:stream';
import { net, session, type Session } from 'electron';
import type { Transport, TransportResponse } from './client';

const PARTITION = 'nusic-net'; // no "persist:" prefix: memory only

let netSession: Session | undefined;

/** Listens at once, so no chunk is lost before the client starts reading. */
function chunks(res: Electron.IncomingMessage, signal: AbortSignal): AsyncIterable<Uint8Array> {
  const events = on(res, 'data', { signal, close: ['end'] }) as AsyncIterable<[Buffer]>;
  return (async function* () {
    for await (const [chunk] of events) yield chunk;
  })();
}

export const electronTransport: Transport = (req) =>
  new Promise<TransportResponse>((resolve, reject) => {
    netSession ??= session.fromPartition(PARTITION, { cache: false });
    const r = net.request({
      url: req.url,
      method: req.method,
      headers: req.headers,
      session: netSession,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'manual',
    });
    const abort = (): void => {
      r.abort();
      reject(new Error('aborted'));
    };
    if (req.signal.aborted) {
      abort();
      return;
    }
    req.signal.addEventListener('abort', abort, { once: true });
    r.on('redirect', (status, _method, location) => {
      r.abort();
      resolve({ status, headers: { location }, body: Readable.from([]) });
    });
    r.on('response', (res) => {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(res.headers))
        headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
      resolve({ status: res.statusCode, headers, body: chunks(res, req.signal) });
    });
    r.on('error', reject);
    if (req.body) r.write(Buffer.from(req.body));
    r.end();
  });
