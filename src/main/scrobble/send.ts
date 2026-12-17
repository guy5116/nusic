// What came of sending a batch of scrobbles, the same for both services (ADR-303).
import type { NetClient, NetError, NetRequest } from '../net/client';

export type SendOutcome =
  /** The service took the batch; `retry` holds the indices it asked to have sent again later. */
  | { kind: 'sent'; retry: number[] }
  /** The service refused the credentials: nothing more is sent until the user connects again. */
  | { kind: 'auth' }
  /** The service refused this batch as it is (a 400): sending it again unchanged won't help. */
  | { kind: 'refused' }
  /** Not now: offline, unreachable, a server error or a rate limit. Kept and tried again. */
  | { kind: 'later'; offline: boolean; rateLimited: boolean; retryAfterMs?: number };

export const later = (
  rateLimited: boolean,
  retryAfterMs?: number,
  offline = false,
): SendOutcome => ({
  kind: 'later',
  offline,
  rateLimited,
  ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
});

/** A failed exchange as an outcome. */
export function failed(e: NetError): SendOutcome {
  if (e.code === 'NET_OFFLINE') return later(false, undefined, true);
  if (e.code === 'NET_RATE_LIMITED') return later(true, e.retryAfterMs);
  const s = e.status;
  if (s === 401 || s === 403) return { kind: 'auth' };
  // Only answers that say the request itself is wrong: anything else may pass, and a refusal
  // ends in dropping a scrobble (ADR-303). The net client keeps no body to read a code from.
  if (s === 400 || s === 413 || s === 422) return { kind: 'refused' };
  return later(false);
}

/**
 * POSTs and reads a JSON answer, if any. A 2xx whose body isn't JSON is still an answer: the
 * status says the service took the request, and sending it again could count it twice.
 */
export async function post(
  http: Pick<NetClient, 'request'>,
  req: Omit<NetRequest, 'method'>,
): Promise<{ ok: true; body: unknown } | { ok: false; error: NetError }> {
  const r = await http.request({
    ...req,
    method: 'POST',
    timeoutMs: 20_000,
    maxBytes: req.maxBytes ?? 256 * 1024,
    headers: { accept: 'application/json', ...req.headers },
  });
  if (!r.ok) return r;
  try {
    return { ok: true, body: JSON.parse(new TextDecoder().decode(r.value.body)) as unknown };
  } catch {
    return { ok: true, body: null };
  }
}
