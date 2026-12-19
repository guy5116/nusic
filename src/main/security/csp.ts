// Per-window Content Security Policy (security.md §2, ADR-013).
import { SCHEME_MEDIA, SCHEME_VIZ } from '../../shared/constants';
import type { WindowKind } from '../../shared/windows';

const MEDIA = `${SCHEME_MEDIA}:`;
const VIZ = `${SCHEME_VIZ}:`;

const base = "object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

const policies: Record<WindowKind | 'asset', Record<string, string>> = {
  ui: {
    'default-src': "'none'",
    'script-src': "'self'",
    'style-src': "'self'",
    'img-src': `'self' ${MEDIA} data: blob:`,
    'font-src': "'self'",
    'connect-src': "'self'",
    'worker-src': "'self' blob:",
    'frame-src': VIZ,
    'media-src': "'none'",
    'form-action': "'none'",
  },
  engine: {
    'default-src': "'none'",
    'script-src': "'self'",
    'connect-src': `'self' ${MEDIA}`,
    'media-src': `${MEDIA} blob:`,
    'worker-src': "'self' blob:",
    'form-action': "'none'",
  },
  tasks: {
    'default-src': "'none'",
    'script-src': "'self'",
    'img-src': `${MEDIA} data: blob:`,
    // The bundled faces Rewind's cards are drawn in (ADR-515); nothing from elsewhere.
    'font-src': "'self'",
    'connect-src': `'self' ${MEDIA}`,
    'worker-src': "'self' blob:",
  },
  // Scripts loaded as workers take the policy of their own response.
  asset: {
    'default-src': "'none'",
    'script-src': "'self'",
    'connect-src': "'self'",
  },
  mini: {},
};
policies.mini = policies.ui;

export interface DevCspOptions {
  origin: string;
  styleNonce: string;
}

export function cspFor(kind: WindowKind | 'asset', dev?: DevCspOptions): string {
  const p = { ...policies[kind] };
  if (dev) {
    // Dev builds may add the Vite origin and its websocket (security.md §2), plus ADR-019's nonce.
    const ws = dev.origin.replace(/^http/, 'ws');
    p['script-src'] = `${p['script-src'] ?? "'self'"} ${dev.origin}`;
    p['connect-src'] = `${p['connect-src'] ?? "'self'"} ${dev.origin} ${ws}`;
    if (p['style-src']) p['style-src'] = `${p['style-src']} 'nonce-${dev.styleNonce}'`;
  }
  return [...Object.entries(p).map(([k, v]) => `${k} ${v}`), base].join('; ');
}

/**
 * The Milkdrop frame's policy (security.md §2, ADR-477): 'unsafe-eval' here and nowhere else, for
 * the presets' equations; nothing remote and no fetching at all. Only the UI may embed it.
 */
export function vizCsp(ancestors: Iterable<string>): string {
  return [
    "default-src 'none'",
    "script-src 'self' 'unsafe-eval'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "connect-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${[...ancestors].join(' ')}`,
  ].join('; ');
}

/**
 * The classic-skin frame's policy (ADR-495): no 'unsafe-eval' (Webamp needs none); images only
 * from the skin's own decoded bitmaps (blob:) and the sprites cut from them (data:); fetch only
 * from its own origin, for the skin file. Webamp's <style> tags are refused and applied through the
 * CSSOM instead. Only the UI may embed it.
 */
export function skinCsp(ancestors: Iterable<string>): string {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    'img-src data: blob:',
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${[...ancestors].join(' ')}`,
  ].join('; ');
}

/** Which window a document path belongs to: /renderer/ → ui, /engine/ → engine, … */
export function kindForPath(pathname: string): WindowKind | 'asset' {
  const first = pathname.split('/')[1] ?? '';
  switch (first) {
    case 'renderer':
      return 'ui';
    case 'mini':
      return 'mini';
    case 'engine':
      return 'engine';
    case 'tasks':
      return 'tasks';
    default:
      return 'asset';
  }
}
