// LRCLIB (services.md; API checked against lrclib.net/docs.md on 2026-12-16, ADR-283): one
// `GET /api/get` by the track's signature. LRCLIB asks for an identifying User-Agent (the net
// client sends one), sequential requests a little apart, and that Retry-After is honored (the
// client does). A 404 means it has none; nothing else is cached as an answer.
import { z } from 'zod';
import { parseLrc, plainLyrics, type Lyrics } from '../../shared/lyrics';
import { ok, type Result } from '../../shared/result';
import type { NetClient, NetError } from '../net/client';

export const LRCLIB_GET = 'https://lrclib.net/api/get';
/** "Send requests sequentially … with a short delay between requests (200–500 ms)." */
const SPACING_MS = 500;
/** Lyrics are a few KB; a record also carries a YAML copy (`lyricsfile`). */
const MAX_BYTES = 1024 * 1024;

const text = z.string().nullish();
/** The fields of a lyrics record Nusic reads; the rest are ignored. */
export const RecordSchema = z.object({
  id: z.number().int(),
  trackName: text,
  artistName: text,
  albumName: text,
  duration: z.number().nullish(),
  instrumental: z.boolean().nullish(),
  plainLyrics: text,
  syncedLyrics: text,
});
export type LrclibRecord = z.output<typeof RecordSchema>;

export interface LyricsQuery {
  title: string;
  artist: string;
  album: string | null;
  durationMs: number | null;
}

/** A record's lyrics: synced when it has them, else plain; none for an instrumental. */
export function recordLyrics(r: LrclibRecord): Lyrics | null {
  if (r.instrumental) return null;
  return (
    (r.syncedLyrics ? parseLrc(r.syncedLyrics) : null) ??
    (r.plainLyrics ? plainLyrics(r.plainLyrics) : null)
  );
}

/** `/api/get`'s query: title and artist are required; album and length sharpen the match. */
export function lrclibUrl(q: LyricsQuery): string {
  const params = new URLSearchParams({ track_name: q.title, artist_name: q.artist });
  if (q.album) params.set('album_name', q.album);
  const s = q.durationMs === null ? 0 : Math.round(q.durationMs / 1000);
  if (s >= 1 && s <= 3600) params.set('duration', String(s)); // the API's range
  return `${LRCLIB_GET}?${params.toString()}`;
}

export interface Lrclib {
  /** LRCLIB's lyrics for the track, null when it has none; an error when it couldn't answer. */
  get(q: LyricsQuery): Promise<Result<Lyrics | null, NetError>>;
}

export function createLrclib(deps: {
  http: Pick<NetClient, 'json'>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Lrclib {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  /** When the next request may start: SPACING_MS after the last one ended. */
  let next = 0;
  /** The requests asked for, one at a time in the order asked. */
  let queue: Promise<unknown> = Promise.resolve();
  const ask = async (q: LyricsQuery): Promise<Result<Lyrics | null, NetError>> => {
    if (next > now()) await sleep(next - now());
    try {
      const r = await deps.http.json(
        {
          url: lrclibUrl(q),
          purpose: 'lyrics',
          timeoutMs: 20_000,
          retries: 1,
          maxBytes: MAX_BYTES,
        },
        RecordSchema,
      );
      if (r.ok) return ok(recordLyrics(r.value));
      return r.error.status === 404 ? ok(null) : r;
    } finally {
      next = now() + SPACING_MS;
    }
  };
  return {
    get(q) {
      const r = queue.then(() => ask(q));
      queue = r.catch(() => undefined);
      return r;
    },
  };
}
