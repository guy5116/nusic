// Rotating log files under userData/logs (security.md §5: lines arrive already redacted).
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';

// ponytail: synchronous appends keep rotation safe on Windows (no rename of an open stream);
// switch to a buffered writer if logging ever shows up on a hot path.
export function rotatingFileSink(
  dir: string,
  name = 'main',
  maxBytes = 5 * 1024 * 1024,
  keep = 3,
): (line: string) => void {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.log`);
  let fd: number | null = openSync(file, 'a', 0o600);
  let size = fstatSync(fd).size;
  const rotate = (): void => {
    rmSync(join(dir, `${name}.${String(keep)}.log`), { force: true });
    for (let i = keep - 1; i >= 1; i--) {
      const from = join(dir, `${name}.${String(i)}.log`);
      if (existsSync(from)) renameSync(from, join(dir, `${name}.${String(i + 1)}.log`));
    }
    renameSync(file, join(dir, `${name}.1.log`));
  };
  return (line) => {
    const data = `${line}\n`;
    if (fd !== null && size + Buffer.byteLength(data) > maxBytes) {
      closeSync(fd);
      fd = null;
      // Counted from 0 even when the rotation fails, so the next try waits another maxBytes.
      size = 0;
      try {
        rotate();
      } catch {
        // A reader holds a file without share-delete (Windows) or the folder went read-only:
        // this file goes on growing until a later rotation works (ADR-581).
      }
    }
    // Reopened here, not in the rotation: a failed open is tried again with the next line.
    fd ??= openSync(file, 'a', 0o600);
    size += writeSync(fd, data);
  };
}
