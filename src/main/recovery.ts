// Failure handling for the paths that exist so far (architecture.md §10).
import { app, dialog, type BrowserWindow } from 'electron';
import { t } from '../shared/i18n';
import { logger } from './util/logger';

const log = logger('recovery');

/**
 * Engine crash: recreate it. `onCrash` runs before the new window exists; `repeated` is a second
 * crash within 60 s, which stays paused and tells the user. The player restores queue and position.
 */
export function watchEngine(
  create: () => BrowserWindow,
  onCrash: (repeated: boolean) => void,
): void {
  let lastCrash = 0;
  const attach = (win: BrowserWindow): void => {
    win.webContents.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit') return;
      const now = Date.now();
      const repeated = now - lastCrash < 60_000;
      lastCrash = now;
      log.error('engine process gone', details.reason, repeated ? '(repeated)' : '');
      if (!win.isDestroyed()) win.destroy();
      onCrash(repeated);
      attach(create());
    });
  };
  attach(create());
}

/** UI crash: reload the window; playback lives in the engine and is unaffected. */
export function watchUi(win: BrowserWindow): void {
  win.webContents.on('render-process-gone', (_e, details) => {
    if (details.reason === 'clean-exit' || win.isDestroyed()) return;
    log.error('ui process gone', details.reason);
    win.webContents.reload();
  });
}

/**
 * Uncaught exception in main: log (redacted), tell the user, shut down cleanly. While quitting
 * there is no one to tell, and a modal box would block the exit for good: log only.
 */
export function installFatalHandlers(): void {
  let quitting = false;
  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('will-quit', () => {
    quitting = true;
  });
  const fatal = (e: unknown): void => {
    log.error(quitting ? 'uncaught in main while quitting' : 'uncaught in main', e);
    if (quitting) return;
    if (app.isReady()) dialog.showErrorBox(t('dialog.fatal.title'), t('dialog.fatal.message'));
    app.quit();
  };
  process.on('uncaughtException', fatal);
  process.on('unhandledRejection', fatal);
}
