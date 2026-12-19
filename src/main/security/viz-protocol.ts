// nusic-viz:// serves the Milkdrop frame (phase-7 §7.2, ADR-477): its page and the files that page
// loads, read once from the built renderer folder (the remote page's allowlist, `loadPage`), each
// with the frame's own CSP. No other path is served, so nothing can be reached by traversal.
import { VIZ_HOST } from '../../shared/constants';
import type { PageFile } from '../net/remote-server';
import { loadPage } from '../remote/service';
import { logger } from '../util/logger';
import { vizCsp } from './csp';

const log = logger('viz-protocol');
const notFound = (): Response => new Response(null, { status: 404 });

export function createVizProtocolHandler(
  rendererDir: string,
  origins: () => ReadonlySet<string>,
): (req: Request) => Promise<Response> {
  let page: Promise<ReadonlyMap<string, PageFile> | null> | null = null;
  return async (req) => {
    let url: URL;
    try {
      url = new URL(req.url);
    } catch {
      return new Response(null, { status: 400 });
    }
    if (url.host !== VIZ_HOST || req.method !== 'GET') return notFound();
    page ??= loadPage(rendererDir, 'viz').catch((e: unknown) => {
      log.error('the frame page is missing', e);
      page = null; // try again next time
      return null;
    });
    const file = (await page)?.get(url.pathname);
    if (!file) return notFound();
    return new Response(new Uint8Array(file.body), {
      headers: {
        'Content-Type': file.type,
        'Content-Security-Policy': vizCsp(origins()),
        'X-Content-Type-Options': 'nosniff',
      },
    });
  };
}
