// One temp folder per test run. Tests make their own folders with mkdtemp(tmpdir()) and most
// don't remove them; pointing TMPDIR, TEMP and TMP here (workers and launched apps inherit it)
// and removing it when the runner exits keeps the system temp folder from filling up.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Called from a test runner's config. The runner creates the folder; workers that load the config again reuse it. */
export function useRunTmp(prefix: string): void {
  if (process.env.NUSIC_RUN_TMP) return;
  const dir = mkdtempSync(join(tmpdir(), prefix));
  process.env.NUSIC_RUN_TMP = dir;
  process.env.TMPDIR = process.env.TEMP = process.env.TMP = dir;
  process.on('exit', () => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // A file still held open (Windows) leaves this one folder behind; the run's result stands.
    }
  });
}
