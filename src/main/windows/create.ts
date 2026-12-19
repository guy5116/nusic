import { BrowserWindow } from 'electron';
import { APP_NAME, APP_ORIGIN, MINI_WINDOW_TITLE } from '../../shared/constants';
import { MINI_SIZES, type Chrome, type MiniLayout } from '../../shared/windows';
import { BACKGROUND, windowChrome } from './chrome';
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
function load(win: BrowserWindow, page: Parameters<typeof pageUrl>[0], query = ''): Promise<void> {
  return win.loadURL(pageUrl(page) + query).catch((e: unknown) => {
    log.warn(`${page} load failed`, e);
    throw e;
  });
}

/** `sinkId`: the output device the engine's context starts on ('' is the system default). */
export function createEngineWindow(sinkId: string): BrowserWindow {
  const win = new BrowserWindow({
    show: false,
    title: `${APP_NAME} engine`,
    webPreferences: hardenedPreferences('engine', {
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    }),
  });
  registerWindow('engine', win);
  load(win, 'engine', sinkId === '' ? '' : `?sink=${encodeURIComponent(sinkId)}`).catch(
    () => undefined,
  );
  return win;
}

export function createUiWindow(
  chrome: Chrome,
  /** Start minimized (phase-5 §5.1): hidden in the tray, or minimized without one (ADR-312). */
  mode: 'normal' | 'hidden' | 'minimized' = 'normal',
): BrowserWindow {
  const win = new BrowserWindow({
    title: APP_NAME,
    width: 1280,
    height: 820,
    minWidth: 760,
    minHeight: 520,
    show: false,
    // Started in the tray, the page is hidden until shown, so it draws and renders nothing; by
    // default Electron paints a window made hidden and reports its page as visible (ADR-537).
    paintWhenInitiallyHidden: mode !== 'hidden',
    ...windowChrome(chrome),
    webPreferences: hardenedPreferences('ui'),
  });
  registerWindow('ui', win);
  win.once('ready-to-show', () => {
    if (mode === 'normal') win.show();
    // Wayland has no minimized state: there the window simply shows, unfocused.
    else if (mode === 'minimized') {
      win.showInactive();
      win.minimize();
    }
  });
  load(win, 'renderer').catch(() => undefined);
  return win;
}

/**
 * The mini player (phase-5 §5.1): frameless, sized for its layout, and titled exactly
 * `Nusic Mini` so compositor rules can float or pin it. Wayland ignores always-on-top and
 * position requests from apps (platform-notes.md).
 */
export function createMiniWindow(
  layout: MiniLayout,
  alwaysOnTop: boolean,
  /** The UI scale: the mini player shares the UI's origin, so its zoom too (ADR-424). */
  scale: number,
): BrowserWindow {
  const win = new BrowserWindow({
    title: MINI_WINDOW_TITLE,
    ...miniSize(layout, scale),
    useContentSize: true,
    frame: false,
    alwaysOnTop,
    maximizable: false,
    fullscreenable: false,
    show: false,
    backgroundColor: BACKGROUND,
    webPreferences: hardenedPreferences('mini'),
  });
  // The page never renames the window: rules match this title.
  win.on('page-title-updated', (e) => {
    e.preventDefault();
  });
  registerWindow('mini', win);
  win.once('ready-to-show', () => {
    win.show();
  });
  load(win, 'mini').catch(() => undefined);
  return win;
}

/** The mini player's content size for its layout at this UI scale. */
export function miniSize(layout: MiniLayout, scale: number): { width: number; height: number } {
  const { width, height } = MINI_SIZES[layout];
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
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
