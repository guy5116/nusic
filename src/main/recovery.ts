// Failure handling for the paths that exist so far (architecture.md §10).
import { readFileSync, writeFileSync } from 'node:fs';
import { app, dialog, type BrowserWindow } from 'electron';
import { z } from 'zod';
import { t } from '../shared/i18n';
import { logger } from './util/logger';

const log = logger('recovery');

/** Main hit an uncaught error: this launch didn't end cleanly, whatever runs after. */
let fatalSeen = false;
/** The app is quitting: nothing is recreated. */
let quitting = false;

/** Engine crashes in a row (each within 60 s of the one before) after which none is recreated. */
export const ENGINE_CRASHES_MAX = 5;

export interface EngineCrash {
  /** Crashes in a row, this one included. From the second, playback stays paused. */
  inARow: number;
  /** The last one allowed: no new engine comes (ADR-584). */
  gaveUp: boolean;
}

/**
 * Engine crash: recreate it. `onCrash` runs before the new window exists; the player restores the
 * queue and position. A crash within 60 s of the last stays paused and skips the track that was
 * loaded, and each one waits longer before the next engine (1, 2, 4 s), so a file that crashes
 * the engine as it loads can't spin a loop. After ENGINE_CRASHES_MAX in a row there is none.
 */
export function watchEngine(
  create: () => BrowserWindow,
  onCrash: (crash: EngineCrash) => void,
  wait: (ms: number, fn: () => void) => void = (ms, fn) => {
    setTimeout(fn, ms);
  },
): void {
  let lastCrash = Number.NEGATIVE_INFINITY;
  let inARow = 0;
  const attach = (win: BrowserWindow): void => {
    win.webContents.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit') return;
      const now = Date.now();
      inARow = now - lastCrash < 60_000 ? inARow + 1 : 1;
      lastCrash = now;
      const gaveUp = inARow >= ENGINE_CRASHES_MAX;
      log.error('engine process gone', details.reason, `(${String(inARow)} in a row)`);
      if (!win.isDestroyed()) win.destroy();
      onCrash({ inARow, gaveUp });
      if (gaveUp) return;
      if (inARow === 1) {
        attach(create());
        return;
      }
      wait(1000 * 2 ** (inARow - 2), () => {
        if (!quitting) attach(create());
      });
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
