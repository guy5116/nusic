// Launch crashes in a row (architecture.md §10): three offer safe mode (phase-6 §6.4).
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { addLogSink } from './util/logger';

const app = { on: vi.fn(), isReady: () => true, quit: vi.fn() };
const dialog = { showErrorBox: vi.fn() };
vi.mock('electron', () => ({ app, dialog }));

const { installFatalHandlers, launchGuard } = await import('./recovery');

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
