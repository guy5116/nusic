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
  let fd = openSync(file, 'a', 0o600);
  let size = fstatSync(fd).size;
  return (line) => {
    const data = `${line}\n`;
    if (size + Buffer.byteLength(data) > maxBytes) {
      closeSync(fd);
      rmSync(join(dir, `${name}.${String(keep)}.log`), { force: true });
      for (let i = keep - 1; i >= 1; i--) {
        const from = join(dir, `${name}.${String(i)}.log`);
        if (existsSync(from)) renameSync(from, join(dir, `${name}.${String(i + 1)}.log`));
      }
      renameSync(file, join(dir, `${name}.1.log`));
      fd = openSync(file, 'a', 0o600);
      size = 0;
    }
    size += writeSync(fd, data);
  };
}
