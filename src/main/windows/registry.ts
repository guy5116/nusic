import type { BrowserWindow, WebContents, WebPreferences } from 'electron';
import { join } from 'node:path';
import type { WindowKind } from '../../shared/windows';

const kindByContents = new Map<number, WindowKind>();
const windowByKind = new Map<WindowKind, BrowserWindow>();

export function registerWindow(kind: WindowKind, win: BrowserWindow): void {
  const id = win.webContents.id;
  kindByContents.set(id, kind);
  windowByKind.set(kind, win);
  win.on('closed', () => {
    kindByContents.delete(id);
    if (windowByKind.get(kind) === win) windowByKind.delete(kind);
  });
}

export function kindOf(wc: WebContents | null | undefined): WindowKind | undefined {
  return wc ? kindByContents.get(wc.id) : undefined;
}

export function getWindow(kind: WindowKind): BrowserWindow | undefined {
  const w = windowByKind.get(kind);
  return w && !w.isDestroyed() ? w : undefined;
}

export function allWindows(): [WindowKind, BrowserWindow][] {
  return [...windowByKind.entries()].filter(([, w]) => !w.isDestroyed());
}

/** The hardened webPreferences every window gets (security.md §2). */
export function hardenedPreferences(
  kind: WindowKind,
  extra: Partial<WebPreferences> = {},
): WebPreferences {
  return {
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    webviewTag: false,
    spellcheck: false,
    preload: join(import.meta.dirname, `../preload/${kind === 'mini' ? 'ui' : kind}.cjs`),
    ...extra,
  };
}
