import { BrowserWindow } from 'electron';
import { APP_NAME, APP_ORIGIN } from '../../shared/constants';
import { devServerUrl } from '../security/origins';
import { logger } from '../util/logger';
import { getWindow, hardenedPreferences, registerWindow } from './registry';

const log = logger('windows');

/** URL of a page: the Vite server in dev, nusic-app:// otherwise. */
export function pageUrl(page: 'renderer' | 'engine' | 'tasks' | 'mini'): string {
  return `${devServerUrl() ?? APP_ORIGIN}/${page}/index.html`;
}

/**
 * A failed or aborted load (for example a window destroyed mid-load after a crash) must not reach
 * the global unhandled-rejection handler, which would quit the app (architecture.md §10).
 */
function load(win: BrowserWindow, page: Parameters<typeof pageUrl>[0]): Promise<void> {
  return win.loadURL(pageUrl(page)).catch((e: unknown) => {
    log.warn(`${page} load failed`, e);
    throw e;
  });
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
  load(win, 'engine').catch(() => undefined);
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
  load(win, 'renderer').catch(() => undefined);
  return win;
}

const TASKS_IDLE_MS = 60_000;
let tasksReady: Promise<BrowserWindow> | undefined;
let tasksIdle: NodeJS.Timeout | undefined;

/**
 * The hidden tasks window decodes untrusted images (ADR-015). Created on demand, destroyed after
 * 60 s idle, recreated on the next request if it died (architecture.md §1, §10).
 */
export function tasksWindow(): Promise<BrowserWindow> {
  clearTimeout(tasksIdle);
  tasksIdle = setTimeout(() => getWindow('tasks')?.destroy(), TASKS_IDLE_MS);
  tasksIdle.unref();
  if (tasksReady && getWindow('tasks')) return tasksReady;
  const win = new BrowserWindow({
    show: false,
    title: `${APP_NAME} tasks`,
    webPreferences: hardenedPreferences('tasks'),
  });
  registerWindow('tasks', win);
  win.webContents.on('render-process-gone', () => {
    log.warn('tasks window process gone; recreating on next request');
    if (!win.isDestroyed()) win.destroy();
  });
  const ready = load(win, 'tasks').then(
    () => win,
    (e: unknown) => {
      if (!win.isDestroyed()) win.destroy(); // so the next request starts afresh
      throw e;
    },
  );
  win.on('closed', () => {
    // A replacement may already exist (the old window closes asynchronously after a crash).
    if (tasksReady === ready) tasksReady = undefined;
  });
  tasksReady = ready;
  return ready;
}
