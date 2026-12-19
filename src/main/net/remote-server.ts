// The LAN remote's HTTP server (phase-5 §5.5, security.md §6, ADR-350). It lives in src/main/net,
// like the OAuth listener (ADR-182), so the lint ban on `node:http` stays as it is.
//
// - Binds one address the user chose; never a wildcard.
// - Every request's `Host` must be exactly that address and port (DNS rebinding).
// - The page and its strings are public; everything under /api/ needs `Authorization: Bearer`.
//   No cookies, no CORS headers: another site can neither ride a session nor read an answer.
// - Rate limits per device, and per address for anything unauthenticated; size caps on the URL,
//   the headers and the one body (a command). Answers never carry a path or audio.
// - Nothing logged holds a query, a header or a body: refusals log their status and path only.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  API,
  QUERY_MAX,
  TOKEN_RE,
  WIRE_ART_SIZES,
  type Role,
  type WireCommand,
  type WireResult,
  type WireState,
  type WireTrack,
} from '../../remote-web/api';
import { err, ok, type Result } from '../../shared/result';

export interface RemoteDevice {
  id: string;
  role: Role;
}

export interface RemoteHandlers {
  /** The paired device a token belongs to; null for an unknown or revoked one. */
  auth(token: string): RemoteDevice | null;
  strings(): Record<string, string>;
  state(device: RemoteDevice): WireState;
  search(device: RemoteDevice, query: string): WireTrack[];
  /** A cover thumbnail (WebP); null when there is none. */
  art(hash: string, size: number): Promise<Buffer | null>;
  command(device: RemoteDevice, cmd: WireCommand): Promise<WireResult>;
}

export interface PageFile {
  body: Buffer;
  type: string;
}

export interface RemoteServer {
  /** `http://<address>:<port>/`. */
  readonly url: string;
  readonly port: number;
  /** Sends every open event stream a fresh state. */
  push(): void;
  /** Ends a device's event streams (it was revoked). */
  drop(deviceId: string): void;
  close(): Promise<void>;
}

/** The page's own policy: its bundle, covers as blob: URLs made from authorized fetches. */
export const REMOTE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; " +
  "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export const LIMITS = {
  urlMax: 2048,
  headerMax: 8 * 1024,
  bodyMax: 4 * 1024,
  connections: 64,
  streamsPerDevice: 2,
  streams: 32,
  /** Each device: bursts of 60, then 2 requests a second (a search per keystroke pause). */
  device: { capacity: 60, perSecond: 2 },
  /**
   * Each device's cover thumbnails, a budget of their own so covers never starve a command: the
   * page opens with up to 31 and a search adds up to 50 (ADR-595).
   */
  art: { capacity: 120, perSecond: 10 },
  /** Unauthenticated requests per address, refusals included: the page, then little else. */
  anonymous: { capacity: 20, perSecond: 0.5 },
  heartbeatMs: 15_000,
  /** What an event stream may hold unread before it's dropped. */
  streamBuffer: 256 * 1024,
  /** Refusals logged: bursts of 20, then one every 10 s. */
  logs: { capacity: 20, perSecond: 0.1 },
} as const;

/** Token buckets by key; the least recently used keys go past `keysMax`. */
export class Buckets {
  private readonly map = new Map<string, { tokens: number; at: number }>();
  constructor(
    private readonly capacity: number,
    private readonly perSecond: number,
    private readonly keysMax = 1024,
  ) {}

  take(key: string, now: number): boolean {
    const b = this.map.get(key) ?? { tokens: this.capacity, at: now };
    b.tokens = Math.min(
      this.capacity,
      b.tokens + (Math.max(0, now - b.at) / 1000) * this.perSecond,
    );
    b.at = now;
    this.map.delete(key);
    this.map.set(key, b);
    if (this.map.size > this.keysMax) {
      const oldest = this.map.keys().next();
      if (!oldest.done) this.map.delete(oldest.value);
    }
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }
}

const HEADERS = {
  'Content-Security-Policy': REMOTE_CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
} as const;

const CommandSchema = z.strictObject({
  id: z.string().min(1).max(100),
  args: z.record(z.string(), z.unknown()).default({}),
});

function send(
  res: ServerResponse,
  status: number,
  body: string | Buffer,
  type = 'text/plain; charset=utf-8',
  extra: Record<string, string> = {},
): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(status, { ...HEADERS, 'Content-Type': type, ...extra });
  res.end(body);
}
const json = (res: ServerResponse, status: number, value: unknown): void => {
  send(res, status, JSON.stringify(value), 'application/json; charset=utf-8');
};

/** The body, or null past `max` bytes or on a broken stream. */
function readBody(req: IncomingMessage, max: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    if (Number(req.headers['content-length'] ?? 0) > max) {
      resolve(null);
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > max) {
        req.removeAllListeners('data');
        resolve(null);
      } else chunks.push(c);
    });
    req.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    req.on('error', () => {
      resolve(null);
    });
  });
}

const statusOf = (r: WireResult): number =>
  r.ok ? 200 : r.code === 'CMD_FORBIDDEN' ? 403 : r.code?.endsWith('RATE_LIMITED') ? 429 : 400;

export function startRemoteServer(opts: {
  address: string;
  port: number;
  page: ReadonlyMap<string, PageFile>;
  handlers: RemoteHandlers;
  log: { warn(...a: unknown[]): void };
  now?: () => number;
}): Promise<Result<RemoteServer>> {
  const { address, page, handlers, log } = opts;
  const now = opts.now ?? Date.now;
  const anonymous = new Buckets(LIMITS.anonymous.capacity, LIMITS.anonymous.perSecond);
  const devices = new Buckets(LIMITS.device.capacity, LIMITS.device.perSecond);
  const arts = new Buckets(LIMITS.art.capacity, LIMITS.art.perSecond);
  const streams = new Set<{ device: RemoteDevice; res: ServerResponse }>();
  let host = '';
  let port = 0;

  // Only the app's own route names are logged: any other path is the client's text.
  const known = new Set<string>([...page.keys(), ...Object.values(API)]);
  // Refusals come before any budget is charged, so their log lines have one of their own.
  const logs = new Buckets(LIMITS.logs.capacity, LIMITS.logs.perSecond);
  const refuse = (res: ServerResponse, status: number, path: string): void => {
    if (logs.take('', now()))
      log.warn(
        'remote refused',
        status,
        known.has(path) ? path : path.startsWith(API.art) ? API.art : 'other',
      );
    send(res, status, String(status), 'text/plain; charset=utf-8', {
      ...(status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {}),
      ...(status === 429 ? { 'Retry-After': '10' } : {}),
      ...(status === 413 ? { Connection: 'close' } : {}),
    });
  };

  const event = (device: RemoteDevice, res: ServerResponse): void => {
    // A client that stops reading is let go, not buffered for.
    if (res.writableLength > LIMITS.streamBuffer) {
      res.destroy();
      return;
    }
    res.write(`event: state\ndata: ${JSON.stringify(handlers.state(device))}\n\n`);
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const raw = req.url ?? '/';
    if (req.headers.host !== host) {
      refuse(res, 421, '-');
      return;
    }
    if (raw.length > LIMITS.urlMax || !raw.startsWith('/')) {
      refuse(res, 414, '-');
      return;
    }
    const url = URL.parse(raw, 'http://remote.invalid');
    if (!url) {
      refuse(res, 400, '-');
      return;
    }
    const path = url.pathname;
    const ip = req.socket.remoteAddress ?? '';
    const file = page.get(path);
    if (file || path === API.strings) {
      if (req.method !== 'GET') {
        refuse(res, 405, path);
        return;
      }
      if (!anonymous.take(ip, now())) {
        refuse(res, 429, path);
        return;
      }
      if (file) send(res, 200, file.body, file.type);
      else json(res, 200, handlers.strings());
      return;
    }
    if (!path.startsWith('/api/')) {
      refuse(res, 404, path);
      return;
    }
    const token = /^Bearer ([^\s]+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
    const device = TOKEN_RE.test(token) ? handlers.auth(token) : null;
    if (!device) {
      refuse(res, anonymous.take(ip, now()) ? 401 : 429, path);
      return;
    }
    if (!(path.startsWith(API.art) ? arts : devices).take(device.id, now())) {
      refuse(res, 429, path);
      return;
    }
    const method = path === API.command ? 'POST' : 'GET';
    if (req.method !== method) {
      refuse(res, 405, path);
      return;
    }
    if (path === API.state) {
      json(res, 200, handlers.state(device));
      return;
    }
    if (path === API.search) {
      const q = (url.searchParams.get('q') ?? '').trim();
      if (q.length > QUERY_MAX) refuse(res, 400, path);
      else json(res, 200, { tracks: q === '' ? [] : handlers.search(device, q) });
      return;
    }
    if (path.startsWith(API.art)) {
      const m = /^([0-9a-f]{64})\/(\d+)$/.exec(path.slice(API.art.length));
      const size = Number(m?.[2]);
      const bytes =
        m?.[1] && (WIRE_ART_SIZES as readonly number[]).includes(size)
          ? await handlers.art(m[1], size)
          : null;
      if (bytes) send(res, 200, bytes, 'image/webp');
      else refuse(res, 404, path);
      return;
    }
    if (path === API.events) {
      const mine = [...streams].filter((s) => s.device.id === device.id).length;
      if (mine >= LIMITS.streamsPerDevice || streams.size >= LIMITS.streams) {
        refuse(res, 429, path);
        return;
      }
      res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8' });
      const s = { device, res };
      streams.add(s);
      res.on('close', () => {
        streams.delete(s);
      });
      event(device, res);
      return;
    }
    if (path === API.command) {
      if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) {
        refuse(res, 415, path);
        return;
      }
      const body = await readBody(req, LIMITS.bodyMax);
      if (!body) {
        refuse(res, 413, path);
        res.on('finish', () => req.destroy());
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(body.toString('utf8'));
      } catch {
        parsed = null;
      }
      const cmd = CommandSchema.safeParse(parsed);
      if (!cmd.success) {
        refuse(res, 400, path);
        return;
      }
      const r = await handlers.command(device, cmd.data);
      json(res, statusOf(r), r);
      return;
    }
    refuse(res, 404, path);
  }

  const server = createServer(
    {
      maxHeaderSize: LIMITS.headerMax,
      requestTimeout: 10_000,
      headersTimeout: 5_000,
      keepAliveTimeout: 5_000,
    },
    (req, res) => {
      handle(req, res).catch((e: unknown) => {
        log.warn('remote request failed', e instanceof Error ? e.name : 'error');
        send(res, 500, '500');
      });
    },
  );
  server.maxConnections = LIMITS.connections;
  const heartbeat = setInterval(() => {
    api.push();
  }, LIMITS.heartbeatMs);
  heartbeat.unref();

  const api: RemoteServer = {
    get url() {
      return `http://${address}:${String(port)}/`;
    },
    get port() {
      return port;
    },
    push() {
      for (const s of streams) event(s.device, s.res);
    },
    drop(deviceId) {
      for (const s of streams) if (s.device.id === deviceId) s.res.end();
    },
    close() {
      clearInterval(heartbeat);
      for (const s of streams) s.res.end();
      return new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      });
    },
  };

  return new Promise((resolve) => {
    server.once('error', (e: NodeJS.ErrnoException) => {
      clearInterval(heartbeat);
      resolve(
        e.code === 'EADDRINUSE'
          ? err('REMOTE_PORT_IN_USE', 'error.remote.portInUse')
          : err('REMOTE_LISTEN_FAILED', 'error.remote.listenFailed'),
      );
    });
    server.listen({ port: opts.port, host: address, exclusive: true }, () => {
      const a = server.address();
      port = typeof a === 'object' && a ? a.port : opts.port;
      host = `${address}:${String(port)}`;
      resolve(ok(api));
    });
  });
}
