// Failure handling for the paths that exist so far (architecture.md §10).
import { readFileSync, writeFileSync } from 'node:fs';
import { app, dialog, type BrowserWindow } from 'electron';
import { z } from 'zod';
import { t } from '../shared/i18n';
import { logger } from './util/logger';

const log = logger('recovery');

/** Main hit an uncaught error: this launch didn't end cleanly, whatever runs after. */
let fatalSeen = false;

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
    fatalSeen = true;
    log.error(quitting ? 'uncaught in main while quitting' : 'uncaught in main', e);
    if (quitting) return;
    if (app.isReady()) dialog.showErrorBox(t('dialog.fatal.title'), t('dialog.fatal.message'));
    app.quit();
  };
  process.on('uncaughtException', fatal);
  process.on('unhandledRejection', fatal);
}

/** Launches in a row that ended before they finished starting, offered safe mode at three. */
export const CRASHES_BEFORE_SAFE_MODE = 3;
const LaunchFileSchema = z.object({ unfinished: z.number().int().min(0).max(1000) });

export interface LaunchGuard {
  /** Launches in a row, before this one, that ended before they finished starting. */
  readonly crashed: number;
  /** This launch finished starting, or is quitting cleanly: the count starts over. */
  finished(): void;
}

/**
 * Counts launch crashes (architecture.md §10, ADR-413). Each launch adds one to the count in
 * `file` as it starts; finishing (the window up for a while) or a clean quit sets it back to 0.
 * A launch that crashes, is killed or hits an uncaught error in main leaves its one there.
 */
export function launchGuard(file: string): LaunchGuard {
  let crashed = 0;
  try {
    crashed = LaunchFileSchema.parse(JSON.parse(readFileSync(file, 'utf8'))).unfinished;
  } catch {
    // First launch, or a file that isn't ours: none counted.
  }
  const write = (unfinished: number): void => {
    try {
      writeFileSync(file, JSON.stringify({ unfinished }));
    } catch (e) {
      log.warn('launch count not written', e);
    }
  };
  write(Math.min(crashed + 1, 1000));
  let done = false;
  return {
    crashed,
    finished() {
      if (done || fatalSeen) return;
      done = true;
      write(0);
    },
  };
}
