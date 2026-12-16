// The ownership rule for binaries Nusic did not install (security.md §3, ADR-084). They are not
// hash-pinned, so they are accepted only where the current user cannot change them.
import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, win32 } from 'node:path';

export type OwnershipVerdict =
  | { ok: true; path: string }
  | { ok: false; reason: 'missing' | 'not-file' | 'writable' | 'not-system-location' };

/** POSIX: true when the current user owns `path`, can write it, or anyone can. */
async function writableByMe(path: string, uid: number): Promise<boolean> {
  const st = await stat(path);
  // An owner can chmod a read-only file, and root can write anything.
  if (uid === 0 || st.uid === uid || (st.mode & 0o002) !== 0) return true;
  return access(path, constants.W_OK).then(
    () => true,
    () => false,
  );
}

/** Windows: inside Program Files or the Windows folder, and not inside the user's profile. */
export function inWindowsSystemLocation(
  path: string,
  env: Record<string, string | undefined>,
  home: string,
): boolean {
  const inside = (root: string | undefined): boolean => {
    if (!root || !win32.isAbsolute(root)) return false;
    const rel = win32.relative(root.toLowerCase(), path.toLowerCase());
    return rel !== '' && !rel.startsWith('..') && !win32.isAbsolute(rel);
  };
  if (inside(home)) return false;
  return [env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432, env.SystemRoot].some(
    inside,
  );
}

/**
 * Accepts a system binary only if neither it nor any directory above it is writable by the
 * current user. The verdict's path is the resolved one: spawn that, not the symlink.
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
    if (await writableByMe(p, uid).catch(() => true)) return { ok: false, reason: 'writable' };
    if (dirname(p) === p) return { ok: true, path: real };
  }
}
