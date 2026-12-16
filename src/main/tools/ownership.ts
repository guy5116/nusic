// The ownership rule for binaries Nusic did not install (security.md §3, ADR-084). They are not
// hash-pinned, so they are accepted only where only the system can change them.
import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, win32 } from 'node:path';

export type OwnershipVerdict =
  | { ok: true; path: string }
  | { ok: false; reason: 'missing' | 'not-file' | 'writable' | 'not-system-location' };

/**
 * POSIX: true unless only root can change `path`: owned by root, not writable by others or by
 * a group other than root's, and not writable by us (ACLs). Running as root trusts nothing,
 * since root can write anything.
 */
async function changeableByOthers(path: string, uid: number): Promise<boolean> {
  const st = await stat(path);
  if (uid === 0 || st.uid !== 0 || (st.mode & 0o002) !== 0) return true;
  if ((st.mode & 0o020) !== 0 && st.gid !== 0) return true;
  return access(path, constants.W_OK).then(
    () => true,
    () => false,
  );
}

/** Only the standard Program Files folders count, whatever the environment claims. */
const PROGRAM_FILES = /^[a-z]:\\program files( \(x86\))?$/;

/**
 * Windows: inside Program Files (or its x86 twin), not inside the user's profile. The Windows
 * folder is left out because standard users can write some of its subfolders (Temp, Tasks,
 * tracing), and roots from the environment count only if they look like Program Files.
 */
export function inWindowsSystemLocation(
  path: string,
  env: Record<string, string | undefined>,
  home: string,
): boolean {
  const inside = (root: string): boolean => {
    const rel = win32.relative(root.toLowerCase(), path.toLowerCase());
    return rel !== '' && !rel.startsWith('..') && !win32.isAbsolute(rel);
  };
  if (inside(home)) return false;
  return [env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432]
    .map((root) =>
      win32
        .normalize(root ?? '')
        .replace(/\\$/, '')
        .toLowerCase(),
    )
    .some((root) => PROGRAM_FILES.test(root) && inside(root));
}

/**
 * Accepts a system binary only if nobody but root can change it or any directory above it.
 * The verdict's path is the resolved one: spawn that, not the symlink.
 */
export async function checkSystemBinary(file: string): Promise<OwnershipVerdict> {
  let real: string;
  try {
    real = await realpath(file);
    if (!(await stat(real)).isFile()) return { ok: false, reason: 'not-file' };
  } catch {
    return { ok: false, reason: 'missing' };
  }
  if (process.platform === 'win32') {
    // ACLs are not inspected (ADR-084); the location stands in for them.
    return inWindowsSystemLocation(real, process.env, homedir())
      ? { ok: true, path: real }
      : { ok: false, reason: 'not-system-location' };
  }
  const uid = process.getuid?.() ?? 0;
  for (let p = real; ; p = dirname(p)) {
    // A directory that can't even be inspected is treated as writable.
    if (await changeableByOthers(p, uid).catch(() => true))
      return { ok: false, reason: 'writable' };
    if (dirname(p) === p) return { ok: true, path: real };
  }
}
