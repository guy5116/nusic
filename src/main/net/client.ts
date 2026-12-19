// The only HTTP client in main (security.md §4, ADR-080). HTTPS to allowlisted hosts only,
// every redirect hop re-checked by hand, timeouts, polite retries, streamed size caps, an honest
// User-Agent, offline mode, and a Network Activity row per exchange. Full URLs and query
// strings are never logged or stored: they can carry search terms.
import { open } from 'node:fs/promises';
import type { z } from 'zod';
import { APP_NAME, REPO_URL } from '../../shared/constants';
import { ok, type AppError, type Result } from '../../shared/result';
import { APP_VERSION } from '../flavor';
import { logger } from '../util/logger';
import { serviceFor, type Purpose } from './services';

const log = logger('net');

export const USER_AGENT = `${APP_NAME}/${APP_VERSION} (+${REPO_URL})`;
export const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_RETRIES = 3;
export const MAX_REDIRECTS = 5;
const BACKOFF_BASE_MS = 1_000;
/** Longest wait between attempts. A Retry-After beyond it ends the request instead. */
export const BACKOFF_CAP_MS = 30_000;

export type Method = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'DELETE';

export interface TransportRequest {
  url: string;
  method: Method;
  headers: Record<string, string>;
  body?: Uint8Array;
  signal: AbortSignal;
}

export interface TransportResponse {
  status: number;
  /** Lowercase header names. A redirect carries its absolute target in `location`. */
  headers: Record<string, string>;
  body: AsyncIterable<Uint8Array>;
}

/** One HTTP exchange. Never follows redirects; rejects on network errors and when `signal` aborts. */
export type Transport = (req: TransportRequest) => Promise<TransportResponse>;

export interface NetRequest {
  url: string;
  purpose: Purpose;
  method?: Method;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  /** A response body past this many bytes aborts the request. */
  maxBytes?: number;
  /** Per attempt, covering headers and body. */
  timeoutMs?: number;
  /** Extra attempts after a 429, a 5xx, a timeout or a network error. */
  retries?: number;
  /**
   * Streams a 2xx body into this file, created or truncated on every attempt, instead of
   * memory; the response's `body` is then empty. The timeout counts from the latest chunk.
   */
  toFile?: string;
  /** With `toFile`: the bytes received so far in this attempt. */
  onProgress?: (bytes: number) => void;
}

export interface NetResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
}

export interface NetError extends AppError {
  status?: number;
  /** Set when the server asked for a pause longer than the client waits. */
  retryAfterMs?: number;
}

export interface NetLogRow {
  at: number;
  host: string;
  /**
   * `yt-dlp`: a run of that tool against `host`, which bypasses this client (security.md §4).
   * `discord`: a frame to Discord's local IPC, which Discord sends on to its servers (ADR-377).
   */
  purpose: Purpose | 'yt-dlp' | 'yt-dlp-search' | 'discord';
  bytesOut: number;
  bytesIn: number;
  /** HTTP status; null when the exchange failed before one arrived. */
  status: number | null;
}

export interface NetDeps {
  transport: Transport;
  isOffline: () => boolean;
  record?: (row: NetLogRow) => void;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  now?: () => number;
}

export interface NetClient {
  request(req: NetRequest): Promise<Result<NetResponse, NetError>>;
  json<S extends z.ZodType>(req: NetRequest, schema: S): Promise<Result<z.output<S>, NetError>>;
}

type Failure = { ok: false; error: NetError };
const fail = (
  code: string,
  key: string,
  extra: Omit<NetError, 'code' | 'messageKey'> = {},
): Failure => ({
  ok: false,
  error: { code, messageKey: `error.net.${key}`, ...extra },
});

const isRedirect = (s: number): boolean => [301, 302, 303, 307, 308].includes(s);
const retryable = (s: number, idempotent: boolean): boolean =>
  s === 429 || (idempotent && s >= 500);
const CREDENTIAL_HEADERS = ['authorization', 'cookie', 'proxy-authorization'];

/** Retry-After as milliseconds: delta-seconds or an HTTP date. */
export function parseRetryAfter(value: string | undefined, now: number): number | undefined {
  if (value === undefined) return undefined;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const at = Date.parse(v);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/** Exponential backoff with equal jitter: half the step fixed, half random, capped. */
export function backoffMs(attempt: number, random: () => number): number {
  const step = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** attempt);
  return Math.round(step / 2 + random() * (step / 2));
}

/** HTTPS, default port, no credentials in the URL, and the host is allowed for this purpose. */
function checkUrl(raw: string, purpose: Purpose): Result<URL, NetError> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return fail('NET_BAD_URL', 'badUrl');
  }
  if (url.protocol !== 'https:') return fail('NET_NOT_HTTPS', 'blocked');
  if (url.username || url.password || url.port || !serviceFor(url.hostname, purpose)) {
    log.warn('refused a request outside the allowlist', url.hostname, purpose);
    return fail('NET_BLOCKED', 'blocked', { detail: url.hostname });
  }
  url.hash = '';
  return ok(url);
}

export function createNetClient(deps: NetDeps): NetClient {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const random = deps.random ?? Math.random;
  const now = deps.now ?? Date.now;

  type Exchange =
    | { kind: 'response'; res: NetResponse }
    | { kind: 'timeout' | 'failed' }
    | { kind: 'too-large' | 'offline' };

  /** One attempt against one URL. Reads the body under the cap unless it is a redirect. */
  async function exchange(
    url: URL,
    req: NetRequest,
    method: Method,
    headers: Record<string, string>,
    body: Uint8Array | undefined,
  ): Promise<Exchange> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      ctrl.abort('timeout');
    }, req.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const maxBytes = req.maxBytes ?? DEFAULT_MAX_BYTES;
    const row: NetLogRow = {
      at: now(),
      host: url.hostname,
      purpose: req.purpose,
      bytesOut: body?.byteLength ?? 0,
      bytesIn: 0,
      status: null,
    };
    try {
      const res = await deps.transport({
        url: url.href,
        method,
        headers,
        ...(body ? { body } : {}),
        signal: ctrl.signal,
      });
      row.status = res.status;
      if (isRedirect(res.status) || method === 'HEAD') {
        ctrl.abort();
        return {
          kind: 'response',
          res: { status: res.status, headers: res.headers, body: new Uint8Array() },
        };
      }
      const declared = Number(res.headers['content-length']);
      if (declared > maxBytes) {
        ctrl.abort();
        return { kind: 'too-large' };
      }
      const chunks: Uint8Array[] = [];
      const file =
        req.toFile !== undefined && res.status >= 200 && res.status < 300
          ? await open(req.toFile, 'w', 0o600)
          : undefined;
      try {
        for await (const chunk of res.body) {
          // Offline mode stops a transfer already under way, not just the next one (ADR-526).
          if (deps.isOffline()) {
            ctrl.abort();
            return { kind: 'offline' };
          }
          row.bytesIn += chunk.byteLength;
          if (row.bytesIn > maxBytes) {
            ctrl.abort();
            return { kind: 'too-large' };
          }
          if (!file) {
            chunks.push(chunk);
            continue;
          }
          await file.write(chunk);
          timer.refresh(); // a slow download is fine; a stalled one is not
          req.onProgress?.(row.bytesIn);
        }
      } finally {
        await file?.close();
      }
      return {
        kind: 'response',
        res: { status: res.status, headers: res.headers, body: Buffer.concat(chunks) },
      };
    } catch {
      return { kind: ctrl.signal.reason === 'timeout' ? 'timeout' : 'failed' };
    } finally {
      clearTimeout(timer);
      try {
        deps.record?.(row);
      } catch (e) {
        log.warn('could not record a Network Activity row', e); // e.g. the database closed at quit
      }
    }
  }

  /** Attempts one URL with retries. Returns the final response, redirects and errors included. */
  async function attempt(
    url: URL,
    req: NetRequest,
    method: Method,
    headers: Record<string, string>,
    body: Uint8Array | undefined,
  ): Promise<Result<NetResponse, NetError>> {
    const idempotent = method !== 'POST';
    const retries = req.retries ?? DEFAULT_RETRIES;
    for (let n = 0; ; n++) {
      if (deps.isOffline()) return fail('NET_OFFLINE', 'offline');
      const x = await exchange(url, req, method, headers, body);
      if (x.kind === 'offline') return fail('NET_OFFLINE', 'offline');
      if (x.kind === 'too-large')
        return fail('NET_TOO_LARGE', 'tooLarge', { detail: url.hostname });
      const res = x.kind === 'response' ? x.res : undefined;
      const again = res ? retryable(res.status, idempotent) : idempotent;
      const retryAfter = res ? parseRetryAfter(res.headers['retry-after'], now()) : undefined;
      if (again && n < retries && (retryAfter ?? 0) <= BACKOFF_CAP_MS) {
        await sleep(Math.max(retryAfter ?? 0, backoffMs(n, random)));
        continue;
      }
      if (again) log.warn('giving up', url.hostname, req.purpose, res?.status ?? x.kind);
      if (!res)
        return x.kind === 'timeout' ? fail('NET_TIMEOUT', 'timeout') : fail('NET_FAILED', 'failed');
      if (res.status === 429)
        return fail('NET_RATE_LIMITED', 'rateLimited', {
          status: 429,
          ...(retryAfter === undefined ? {} : { retryAfterMs: retryAfter }),
        });
      return ok(res);
    }
  }

  async function request(req: NetRequest): Promise<Result<NetResponse, NetError>> {
    const method = req.method ?? 'GET';
    const body = typeof req.body === 'string' ? new TextEncoder().encode(req.body) : req.body;
    let headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers ?? {})) headers[k.toLowerCase()] = v;
    headers['user-agent'] = USER_AGENT; // honest and fixed; callers cannot override it
    let current = req.url;
    for (let hop = 0; ; hop++) {
      const url = checkUrl(current, req.purpose);
      if (!url.ok) return url;
      const r = await attempt(url.value, req, method, headers, body);
      if (!r.ok) return r;
      const { status } = r.value;
      if (!isRedirect(status)) {
        if (status >= 200 && status < 300) return r;
        return fail('NET_STATUS', 'status', { status, detail: String(status) });
      }
      // Redirects are followed only for safe methods, and each hop is checked again above.
      const location = r.value.headers.location;
      if ((method !== 'GET' && method !== 'HEAD') || hop >= MAX_REDIRECTS || location === undefined)
        return fail('NET_REDIRECT', 'redirect', { status });
      let next: URL;
      try {
        next = new URL(location, url.value);
      } catch {
        return fail('NET_REDIRECT', 'redirect', { status });
      }
      if (next.origin !== url.value.origin)
        headers = Object.fromEntries(
          Object.entries(headers).filter(([k]) => !CREDENTIAL_HEADERS.includes(k)),
        );
      current = next.href;
    }
  }

  async function json<S extends z.ZodType>(
    req: NetRequest,
    schema: S,
  ): Promise<Result<z.output<S>, NetError>> {
    const r = await request({ ...req, headers: { accept: 'application/json', ...req.headers } });
    if (!r.ok) return r;
    let data: unknown;
    try {
      data = JSON.parse(new TextDecoder().decode(r.value.body));
    } catch {
      return fail('NET_BAD_BODY', 'badBody');
    }
    const parsed = schema.safeParse(data);
    return parsed.success ? ok(parsed.data) : fail('NET_BAD_BODY', 'badBody');
  }

  return { request, json };
}
