// nusic-media:// — library audio and images by ID, with hand-rolled Range and CORS
// (architecture.md §3). Renderers never see filesystem paths.
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { mimeFor } from '../util/mime';
import { isInside } from '../util/paths';

export interface MediaTarget {
  /** Absolute path of the file to serve. */
  path: string;
  /** The root it must stay inside (library root or app cache). */
  root: string;
}

export type MediaResolver = (
  kind: string,
  id: string,
) => Promise<MediaTarget | null> | MediaTarget | null;

export type ByteRange = { start: number; end: number } | 'invalid' | null;

/** Parses a single `bytes=` range. Multi-range requests are answered with the full body. */
export function parseRange(header: string | null, size: number): ByteRange {
  if (header === null) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return header.includes(',') ? null : 'invalid';
  const [, s = '', e = ''] = m;
  if (size === 0 || (s === '' && e === '')) return 'invalid';
  if (s === '') {
    const n = Number(e);
    if (n === 0) return 'invalid';
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(s);
  const end = e === '' ? size - 1 : Math.min(Number(e), size - 1);
  if (start >= size || start > end) return 'invalid';
  return { start, end };
}

const KIND = /^(track|art|thumb|preview|theme|spectrum)$/;
const ID = /^[A-Za-z0-9_-]{1,128}(\/[A-Za-z0-9_-]{1,32})?$/;

export function createMediaProtocolHandler(
  resolveMedia: MediaResolver,
  allowedOrigins: () => ReadonlySet<string>,
): (req: Request) => Promise<Response> {
  return async (req) => {
    const headers = new Headers({ Vary: 'Origin', 'X-Content-Type-Options': 'nosniff' });
    const origin = req.headers.get('Origin');
    if (origin !== null && allowedOrigins().has(origin)) {
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges');
    }
    const fail = (status: number): Response => new Response(null, { status, headers });

    let kind: string;
    let id: string;
    try {
      const url = new URL(req.url);
      kind = url.host;
      id = decodeURIComponent(url.pathname.slice(1));
    } catch {
      return fail(400);
    }
    if (!KIND.test(kind) || !ID.test(id)) return fail(404);

    const target = await resolveMedia(kind, id);
    if (!target) return fail(404);
    let file: string;
    let size: number;
    try {
      file = await realpath(target.path);
      const root = await realpath(target.root);
      if (!isInside(file, root)) return fail(404);
      const st = await stat(file);
      if (!st.isFile()) return fail(404);
      size = st.size;
    } catch {
      return fail(404);
    }

    headers.set('Accept-Ranges', 'bytes');
    headers.set('Content-Type', mimeFor(file));
    const range = parseRange(req.headers.get('Range'), size);
    if (range === 'invalid') {
      headers.set('Content-Range', `bytes */${String(size)}`);
      return fail(416);
    }
    const { start, end } = range ?? { start: 0, end: size - 1 };
    headers.set('Content-Length', String(size === 0 ? 0 : end - start + 1));
    if (range)
      headers.set('Content-Range', `bytes ${String(start)}-${String(end)}/${String(size)}`);
    const status = range ? 206 : 200;
    if (req.method === 'HEAD' || size === 0) return new Response(null, { status, headers });
    const body = Readable.toWeb(
      createReadStream(file, { start, end }),
    ) as unknown as ReadableStream<Uint8Array>;
    return new Response(body, { status, headers });
  };
}
