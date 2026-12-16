import { BrowserWindow } from 'electron';
import { APP_NAME, APP_ORIGIN } from '../../shared/constants';
import { devServerUrl } from '../security/origins';
import { hardenedPreferences, registerWindow } from './registry';

/** URL of a page: the Vite server in dev, nusic-app:// otherwise. */
export function pageUrl(page: 'renderer' | 'engine' | 'tasks' | 'mini'): string {
  return `${devServerUrl() ?? APP_ORIGIN}/${page}/index.html`;
}

// Matches --surface-0 (tokens.css) so the first frame is not a white flash.
const BACKGROUND = '#130e0b';

export function createEngineWindow(): BrowserWindow {
  const win = new BrowserWindow({
    show: false,
    title: `${APP_NAME} engine`,
    webPreferences: hardenedPreferences('engine', {
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    }),
  });
  registerWindow('engine', win);
  void win.loadURL(pageUrl('engine'));
  return win;
}

export function createUiWindow(titlebar: 'custom' | 'native' | 'none'): BrowserWindow {
  const win = new BrowserWindow({
    title: APP_NAME,
    width: 1280,
    height: 820,
    minWidth: 760,
    minHeight: 520,
    show: false,
    frame: titlebar === 'native',
    backgroundColor: BACKGROUND,
    webPreferences: hardenedPreferences('ui'),
  });
  registerWindow('ui', win);
  win.once('ready-to-show', () => {
    win.show();
  });
  void win.loadURL(pageUrl('renderer'));
  return win;
}
