// nusic-viz:// serves the frames that run untrusted content, each on its own host, so each is its
// own origin and site (a separate renderer process): the Milkdrop frame at `viz` (phase-7 §7.2,
// ADR-477) and the classic-skin frame at `skin` (§7.4, ADR-495). A frame gets its page and the files
// that page loads, read once from the built renderer folder (the remote page's allowlist,
// `loadPage`), each with that frame's own CSP. The skin frame also gets the imported skins, by ID.
// No other path is served, so nothing can be reached by traversal.
import { readFile } from 'node:fs/promises';
import { SKIN_HOST, VIZ_HOST } from '../../shared/constants';
import type { PageFile } from '../net/remote-server';
import { loadPage } from '../remote/service';
import { logger } from '../util/logger';
import { skinCsp, vizCsp } from './csp';

const log = logger('viz-protocol');
const notFound = (): Response => new Response(null, { status: 404 });

const FRAMES = {
  [VIZ_HOST]: { page: 'viz', csp: vizCsp },
  [SKIN_HOST]: { page: 'skin', csp: skinCsp },
} as const;

/** `skinFile` gives the path of an imported skin's copy by its ID, or null (ADR-496). */
export function createVizProtocolHandler(
  rendererDir: string,
  origins: () => ReadonlySet<string>,
  skinFile: (id: string) => string | null = () => null,
): (req: Request) => Promise<Response> {
  const pages = new Map<string, Promise<ReadonlyMap<string, PageFile> | null>>();
  return async (req) => {
    let url: URL;
    try {
      url = new URL(req.url);
    } catch {
      return new Response(null, { status: 400 });
    }
    const frame = url.host === VIZ_HOST || url.host === SKIN_HOST ? FRAMES[url.host] : undefined;
    if (!frame || req.method !== 'GET') return notFound();
    const headers = {
      'Content-Security-Policy': frame.csp(origins()),
      'X-Content-Type-Options': 'nosniff',
    };
    const skin = frame.page === 'skin' && /^\/skins\/([0-9a-f]{64})\.wsz$/.exec(url.pathname);
    if (skin) {
      const path = skinFile(skin[1] ?? '');
      const body = path === null ? null : await readFile(path).catch(() => null);
      if (!body) return notFound();
      return new Response(new Uint8Array(body), {
        headers: { ...headers, 'Content-Type': 'application/zip' },
      });
    }
    let page = pages.get(frame.page);
    if (!page) {
      page = loadPage(rendererDir, frame.page).catch((e: unknown) => {
        log.error('a frame page is missing', frame.page, e);
        pages.delete(frame.page); // try again next time
        return null;
      });
      pages.set(frame.page, page);
    }
    const file = (await page)?.get(url.pathname);
    if (!file) return notFound();
    return new Response(new Uint8Array(file.body), {
      headers: { ...headers, 'Content-Type': file.type },
    });
  };
}
