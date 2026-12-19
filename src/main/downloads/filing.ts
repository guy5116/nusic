// Filing a finished download into a library root (naming.md §2 steps 7–8, §3). Folders are
// created one at a time and each is realpath-checked against the root before anything goes into
// it. Names are compared case-insensitively on every OS: an existing folder that differs only in
// case is reused, and a file name that collides gets " (2)", " (3)", …. The move never replaces a
// file: a hard link claims the name atomically (EEXIST means taken), then the staged copy goes.
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  copyFile,
  link,
  lstat,
  mkdir,
  readdir,
  realpath,
  rename,
  stat,
  unlink,
  utimes,
} from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { TEMP_FILE_PREFIX } from '../../shared/constants';
import { err, ok, type Result } from '../../shared/result';
import { fsyncFile, fsyncFolder } from '../util/atomic';
import { logger } from '../util/logger';
import { isInside } from '../util/paths';
import { fileStem, sanitizeComponent } from '../../shared/sanitize';

const log = logger('downloads');
const fold = (name: string): string => name.normalize('NFC').toLowerCase();
const code = (e: unknown): string | undefined => (e as NodeJS.ErrnoException | null)?.code;

/** Windows paths past this many characters can break other programs (naming.md §2.6). */
const WINDOWS_PATH_WARN = 240;

export interface Filed {
  /** Relative to the root, `/` separators, as tracks.rel_path stores it. */
  rel: string;
  path: string;
}

/**
 * Claims `target` for `src` without ever replacing a file. Same filesystem: a hard link, then
 * the source goes. Where hard links are unsupported (FAT, exFAT, some network shares), a rename
 * after checking the name is free.
 */
export async function claim(
  src: string,
  target: string,
): Promise<'claimed' | 'taken' | 'cross-device'> {
  try {
    await link(src, target);
    // The file is in the library now. The staging copy goes with staging if this fails (a
    // scanner holding it on Windows), so its error must not read as a failed link.
    await unlink(src).catch(() => undefined);
    return 'claimed';
  } catch (e) {
    const c = code(e);
    if (c === 'EEXIST') return 'taken';
    if (c === 'EXDEV') return 'cross-device';
    if (c !== 'EPERM' && c !== 'ENOTSUP' && c !== 'EOPNOTSUPP' && c !== 'ENOSYS') throw e;
  }
  // ponytail: check-then-rename leaves a tiny window on filesystems without hard links; a
  // second writer racing into the same new name there is not a case Nusic creates itself.
  if (
    await lstat(target).then(
      () => true,
      (e: unknown) => code(e) !== 'ENOENT',
    )
  )
    return 'taken';
  await rename(src, target);
  return 'claimed';
}

/**
 * Moves `staged` into `root/<dirs…>/<stem>.<ext>`, sanitizing every component. Fails with
 * SECURITY_PATH if any folder resolves outside the root (a symlink planted in the library).
 */
export async function fileInto(
  root: string,
  dirs: readonly string[],
  stem: string,
  ext: string,
  staged: string,
): Promise<Result<Filed>> {
  const realRoot = await realpath(root);
  let dir = realRoot;
  for (const raw of dirs) {
    const name = sanitizeComponent(raw);
    const existing = (await readdir(dir)).find((e) => fold(e) === fold(name));
    const next = join(dir, existing ?? name);
    await mkdir(next).catch((e: unknown) => {
      if (code(e) !== 'EEXIST') throw e;
    });
    const real = await realpath(next);
    if (!isInside(real, realRoot)) {
      log.warn('a library folder resolves outside its root; nothing was filed');
      return err('SECURITY_PATH', 'error.download.securityPath');
    }
    if (!(await stat(real)).isDirectory()) return err('FILING_FAILED', 'error.download.filing');
    dir = real;
  }

  const base = fileStem(stem, ext);
  const taken = new Set((await readdir(dir)).map(fold));
  let src = staged;
  let copied: string | undefined;
  try {
    for (let n = 1; n < 1000; n++) {
      const name = n === 1 ? `${base}.${ext}` : `${base} (${String(n)}).${ext}`;
      if (taken.has(fold(name))) continue;
      const target = join(dir, name);
      const r = await claim(src, target);
      if (r === 'taken') continue;
      if (r === 'cross-device') {
        if (src !== staged) throw new Error('a copy beside the target is on another device');
        // Another drive: copy beside the target under a hidden temp name, flush, then claim.
        // TEMP_FILE_RE's shape, so a scan removes one a crash left (ADR-273); the extension, not
        // the name, keeps it within 255 bytes.
        copied = join(dir, `${TEMP_FILE_PREFIX}${randomUUID()}-${ext}`);
        await copyFile(src, copied, constants.COPYFILE_EXCL);
        await utimes(copied, new Date(), new Date()); // fresh, for the scanner's temp-file age
        await fsyncFile(copied);
        src = copied;
        n--; // try the same name again
        continue;
      }
      copied = undefined;
      await fsyncFolder(dir);
      if (src !== staged) await unlink(staged).catch(() => undefined);
      if (process.platform === 'win32' && target.length > WINDOWS_PATH_WARN)
        log.warn('a filed path is longer than 240 characters; some Windows programs may fail');
      return ok({ rel: relative(realRoot, target).split(sep).join('/'), path: target });
    }
    return err('FILING_FAILED', 'error.download.filing');
  } finally {
    if (copied) await unlink(copied).catch(() => undefined);
  }
}
