// The OAuth callback listener (phase-3 §3.4, security.md §4, ADR-182). It binds 127.0.0.1 only, on
// a port the OS picks, for at most five minutes. It takes exactly one request: a GET of
// `/callback` whose Host is this address and port and whose `state` matches, then closes. Anything
// else gets a bare 404 and changes nothing, so another page or process can't end the sign-in or
// slip in its own code. The answer's query is never logged.
import { timingSafeEqual } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import { err, ok, type Result } from '../../shared/result';

export const CALLBACK_PATH = '/callback';
export const CALLBACK_TTL_MS = 5 * 60_000;
const HOST = '127.0.0.1';

export interface Loopback {
  /** `http://127.0.0.1:<port>/callback`. */
  redirectUri: string;
  /** The accepted request's query; `LOOPBACK_TIMEOUT` or `LOOPBACK_CLOSED` otherwise. */
  result: Promise<Result<URLSearchParams>>;
  /** Stops waiting (canceled). */
  close(): void;
}

const same = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/gu, (c) => `&#${String(c.charCodeAt(0))};`);

function send(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Security-Policy': "default-src 'none'",
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    Connection: 'close',
  });
  res.end(body);
}

/**
 * Listens for one callback carrying `state`. `page` is the plain text the browser shows once it
 * arrives; nothing from the request is echoed.
 */
export function listenOnce(opts: {
  state: string;
  page: string;
  timeoutMs?: number;
}): Promise<Result<Loopback>> {
  let settle: (r: Result<URLSearchParams>) => void = () => undefined;
  const result = new Promise<Result<URLSearchParams>>((resolve) => {
    settle = resolve;
  });
  let done = false;
  let port = 0;
  const server = createServer((req, res) => {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', `http://${HOST}`);
    } catch {
      url = new URL(`http://${HOST}/`);
    }
    const fits =
      !done &&
      req.method === 'GET' &&
      req.headers.host === `${HOST}:${String(port)}` &&
      url.pathname === CALLBACK_PATH &&
      same(url.searchParams.get('state') ?? '', opts.state);
    if (!fits) {
      send(res, 404, 'text/plain; charset=utf-8', 'Not found');
      return;
    }
    const title = escapeHtml(opts.page);
    send(
      res,
      200,
      'text/html; charset=utf-8',
      `<!doctype html><meta charset="utf-8"><title>${title}</title><p>${title}</p>`,
    );
    finish(ok(url.searchParams));
  });
  const timer = setTimeout(() => {
    finish(err('LOOPBACK_TIMEOUT', 'error.spotify.timeout'));
  }, opts.timeoutMs ?? CALLBACK_TTL_MS);
  timer.unref();
  function finish(r: Result<URLSearchParams>): void {
    if (done) return;
    done = true;
    clearTimeout(timer);
    // No new connections; an open keep-alive one ends after its answer (Connection: close).
    server.close();
    settle(r);
  }
  return new Promise((resolve) => {
    server.once('error', () => {
      finish(err('LOOPBACK_FAILED', 'error.spotify.failed'));
      resolve(err('LOOPBACK_FAILED', 'error.spotify.failed'));
    });
    server.listen(0, HOST, () => {
      const addr = server.address();
      port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve(
        ok({
          redirectUri: `http://${HOST}:${String(port)}${CALLBACK_PATH}`,
          result,
          close: () => {
            finish(err('LOOPBACK_CLOSED', 'error.spotify.canceled'));
          },
        }),
      );
    });
  });
}
