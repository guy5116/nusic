import { open, rename, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

/**
 * Writes a file atomically: temp file in the same directory → fsync → rename (security.md §8).
 * Private (0600) unless a file meant for other programs asks for more (umask still applies).
 */
export async function writeFileAtomic(
  path: string,
  data: string | Uint8Array,
  mode = 0o600,
): Promise<void> {
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  // `wx`: a new file, never something already there under that name (a planted link).
  const fh = await open(tmp, 'wx', mode);
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  try {
    // Over a file another program holds open (Windows: an overlay reading it), retried for 2 s.
    await renameOver(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** Flushes a file to disk. `r+`: on Windows, FlushFileBuffers needs a handle that can write. */
export async function fsyncFile(path: string): Promise<void> {
  const fh = await open(path, 'r+');
  try {
    await fh.sync();
  } finally {
    await fh.close();
  }
}

/** Flushes a folder's entries after a rename (POSIX). Windows can't open a folder: skipped. */
export async function fsyncFolder(path: string): Promise<void> {
  if (process.platform === 'win32') return;
  const fh = await open(path, 'r').catch(() => null);
  if (!fh) return;
  try {
    await fh.sync();
  } catch {
    // some filesystems refuse fsync on folders
  } finally {
    await fh.close();
  }
}

/** Windows refuses a rename over a file another program holds; that is retried for 2 s. */
export async function renameOver(from: string, to: string): Promise<void> {
  for (let waited = 0; ; waited += 100) {
    try {
      await rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (process.platform !== 'win32' || (code !== 'EPERM' && code !== 'EBUSY') || waited >= 2000)
        throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}
