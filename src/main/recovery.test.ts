// Launch crashes in a row (architecture.md §10): three offer safe mode (phase-6 §6.4).
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { launchGuard } from './recovery';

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
