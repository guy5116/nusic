// nusic-app:// serves the built renderer bundles, each document with its window's CSP header.
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { APP_HOST } from '../../shared/constants';
import { logger } from '../util/logger';
import { mimeFor } from '../util/mime';
import { cspFor, kindForPath } from './csp';

const log = logger('app-protocol');
const notFound = (): Response => new Response(null, { status: 404 });

export function createAppProtocolHandler(root: string): (req: Request) => Promise<Response> {
  // A handler that throws shows only as ERR_UNEXPECTED in the window: say what it was.
  return (req) =>
    serve(root, req).catch((e: unknown) => {
      log.error('request failed', req.url, e);
      throw e;
    });
}

async function serve(root: string, req: Request): Promise<Response> {
  let pathname: string;
  try {
    const url = new URL(req.url);
    if (url.host !== APP_HOST) return notFound();
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return new Response(null, { status: 400 });
  }
  const file = resolve(root, `.${pathname}`);
  if (!file.startsWith(root + sep)) return notFound();
  try {
    const body = await readFile(file);
    return new Response(body, {
      headers: {
        'Content-Type': mimeFor(file),
        'Content-Security-Policy': cspFor(kindForPath(pathname)),
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Opener-Policy': 'same-origin',
      },
    });
  } catch {
    return notFound();
  }
}
