import { app } from 'electron';
import { APP_ORIGIN } from '../../shared/constants';
import { FLAVOR } from '../flavor';

/** Pure core of allowedOrigins(), exported for tests. */
export function computeAllowedOrigins(
  packaged: boolean,
  flavor: string,
  rendererUrl: string | undefined,
): ReadonlySet<string> {
  const set = new Set([APP_ORIGIN]);
  if (!packaged && flavor === 'dev' && rendererUrl) {
    set.add(new URL(rendererUrl).origin); // Vite dev server
  }
  return set;
}

/** Every origin check goes through this (architecture.md §2). */
export function allowedOrigins(): ReadonlySet<string> {
  return computeAllowedOrigins(app.isPackaged, FLAVOR, process.env.ELECTRON_RENDERER_URL);
}

export function devServerUrl(): string | undefined {
  const url = process.env.ELECTRON_RENDERER_URL;
  return url && allowedOrigins().has(new URL(url).origin) ? url : undefined;
}

/**
 * Origin of any URL, including custom standard schemes (WHATWG `URL.origin` returns "null" for
 * those). Returns "null" for URLs without a host.
 */
export function originOf(raw: string): string {
  try {
    const u = new URL(raw);
    if (!u.host) return 'null';
    return `${u.protocol}//${u.host}`;
  } catch {
    return 'null';
  }
}
