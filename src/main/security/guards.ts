// Navigation guards, window-open policy and deny-by-default permissions (security.md §2).
import { app, shell, type Session, type WebContents } from 'electron';
import type { WindowKind } from '../../shared/windows';
import { logger } from '../util/logger';
import { kindOf } from '../windows/registry';
import { allowedOrigins, originOf } from './origins';

const log = logger('guards');

let openFailed = (): void => undefined;
/** What the user is told when the system can't open a link (main shows a notice). */
export function onOpenExternalFailed(fn: () => void): void {
  openFailed = fn;
}

/** Opens only parsed http(s) and mailto URLs in the system browser. */
export function openExternalSafe(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (!['https:', 'http:', 'mailto:'].includes(url.protocol)) return false;
  // Windows and macOS reject when no program opens the link (no default browser): a link that
  // won't open is not a fault in main, whose unhandled rejections are fatal (audit S1-2).
  shell.openExternal(url.toString()).catch((e: unknown) => {
    log.warn('the system could not open a link', originOf(raw), e);
    openFailed();
  });
  return true;
}

export function installNavigationGuards(): void {
  app.on('web-contents-created', (_e, wc) => {
    const guard = (e: { preventDefault(): void }, url: string): void => {
      if (!allowedOrigins().has(originOf(url))) {
        e.preventDefault();
        log.warn('blocked navigation to', originOf(url));
      }
    };
    // CSP does not cover WebRTC (ADR-531): no UDP, and TCP only through the session's proxy.
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    wc.on('will-navigate', guard);
    wc.on('will-redirect', guard);
    wc.on('will-attach-webview', (e) => {
      e.preventDefault();
    });
    wc.setWindowOpenHandler(({ url }) => {
      if (!openExternalSafe(url)) log.warn('blocked window.open to', originOf(url));
      return { action: 'deny' };
    });
  });
}

// Per-window allowlist from spike S7 (ADR-011). Everything else is denied. `media` is never
// allowed: it would expose microphone labels and let getUserMedia succeed.
const allowlist: Record<WindowKind, { request: readonly string[]; check: readonly string[] }> = {
  engine: { request: [], check: ['speaker-selection'] },
  ui: { request: [], check: ['local-fonts'] },
  mini: { request: [], check: [] },
  tasks: { request: [], check: [] },
};

export function isPermissionAllowed(
  kind: WindowKind | undefined,
  permission: string,
  mode: 'request' | 'check',
  requestingOrigin: string,
): boolean {
  if (!kind || !allowedOrigins().has(requestingOrigin)) return false;
  return allowlist[kind][mode].includes(permission);
}

export function installPermissionHandlers(ses: Session): void {
  ses.setPermissionRequestHandler((wc: WebContents, permission, callback, details) => {
    const allowed = isPermissionAllowed(
      kindOf(wc),
      permission,
      'request',
      originOf(details.requestingUrl),
    );
    if (!allowed) log.warn('denied permission request', permission);
    callback(allowed);
  });
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin) =>
    isPermissionAllowed(kindOf(wc), permission, 'check', originOf(requestingOrigin)),
  );
  ses.setDevicePermissionHandler(() => false);
}

/**
 * Windows reach the network only through the net client's own partition (rule 11), so their
 * session gets a proxy that refuses every connection: with UDP off, WebRTC's TURN over TCP
 * goes there and fails (ADR-531). Port 1 is tcpmux, which nothing serves. `<-loopback>` drops
 * Chromium's implicit loopback bypass; `devHost` is the dev server's host:port, if any.
 */
export async function refuseWindowNetwork(ses: Session, devHost?: string): Promise<void> {
  await ses.setProxy({
    proxyRules: 'http://127.0.0.1:1',
    proxyBypassRules: ['<-loopback>', ...(devHost ? [devHost] : [])].join(';'),
  });
}
