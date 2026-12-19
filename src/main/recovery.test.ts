// Failure handling (architecture.md §10): launch crashes in a row offer safe mode (phase-6 §6.4),
// engine crashes in a row back off, and the fatal handler survives a broken log.
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserWindow } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { addLogSink } from './util/logger';

const app = { on: vi.fn(), isReady: () => true, quit: vi.fn() };
const dialog = { showErrorBox: vi.fn() };
vi.mock('electron', () => ({ app, dialog }));

const { ENGINE_CRASHES_MAX, installFatalHandlers, launchGuard, watchEngine } =
  await import('./recovery');

describe('launchGuard', () => {
  it('counts launches that never finished starting, and starts over when one does', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'nusic-launch-')), 'launches.json');
    const read = (): unknown => JSON.parse(readFileSync(file, 'utf8'));
    expect(launchGuard(file).crashed).toBe(0);
    expect(read()).toEqual({ unfinished: 1 }); // this one, until it finishes
    expect(launchGuard(file).crashed).toBe(1);
    const third = launchGuard(file);
    expect(third.crashed).toBe(2);
    expect(launchGuard(file).crashed).toBe(3);
    third.finished();
    expect(read()).toEqual({ unfinished: 0 });
    expect(launchGuard(file).crashed).toBe(0);
  });

  it('counts none from a file that is not its own', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'nusic-launch-')), 'launches.json');
    writeFileSync(file, '{"unfinished":-4}');
    expect(launchGuard(file).crashed).toBe(0);
  });
});

// Audit ST1-2 (ADR-581): the fatal handler logged first, so a log that threw (a full disk) threw
// inside the handler, and Node ended the process with code 7: no dialog, no clean quit.
describe('installFatalHandlers', () => {
  it('tells the user and quits even when every log sink throws', () => {
    const on = vi.spyOn(process, 'on').mockImplementation(() => process);
    installFatalHandlers();
    const fatal = on.mock.calls.find(([event]) => event === 'unhandledRejection')?.[1] as
      ((e: unknown) => void) | undefined;
    on.mockRestore();
    addLogSink(() => {
      throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
    });
    expect(fatal).toBeDefined();
    expect(() => fatal?.(new Error('settings write failed'))).not.toThrow();
    expect(dialog.showErrorBox).toHaveBeenCalledOnce();
    expect(app.quit).toHaveBeenCalledOnce();
  });
});

// ADR-584: a file that crashes the engine as it loads made watchEngine recreate it at once,
// forever.
describe('watchEngine', () => {
  const engines = () => {
    const made: { webContents: EventEmitter; isDestroyed(): boolean; destroy(): void }[] = [];
    const create = (): BrowserWindow => {
      let destroyed = false;
      const win = {
        webContents: new EventEmitter(),
        isDestroyed: () => destroyed,
        destroy: () => {
          destroyed = true;
        },
      };
      made.push(win);
      return win as unknown as BrowserWindow;
    };
    const crash = (): void => {
      made.at(-1)?.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    };
    return { made, create, crash };
  };

  it('waits longer after each crash in a row, and stops recreating it after the last allowed', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    try {
      const { made, create, crash } = engines();
      const crashes: [number, boolean][] = [];
      watchEngine(create, (c) => crashes.push([c.inARow, c.gaveUp]));
      crash(); // the first: a new engine at once
      expect(made).toHaveLength(2);
      for (const wait of [1000, 2000, 4000]) {
        crash();
        vi.advanceTimersByTime(wait - 1);
        expect(made.at(-1)?.isDestroyed()).toBe(true);
        vi.advanceTimersByTime(1);
        expect(made.at(-1)?.isDestroyed()).toBe(false);
      }
      expect(made).toHaveLength(5);
      crash();
      vi.advanceTimersByTime(120_000);
      expect(made).toHaveLength(5);
      expect(crashes).toEqual([
        [1, false],
        [2, false],
        [3, false],
        [4, false],
        [ENGINE_CRASHES_MAX, true],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts counting again after a minute without a crash; a clean exit is no crash', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    try {
      const { made, create, crash } = engines();
      const crashes: number[] = [];
      watchEngine(create, (c) => crashes.push(c.inARow));
      crash();
      vi.advanceTimersByTime(60_000);
      crash();
      made.at(-1)?.webContents.emit('render-process-gone', {}, { reason: 'clean-exit' });
      expect(crashes).toEqual([1, 1]);
      expect(made).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
