// Process-tree kill for tools (security.md §3). On POSIX a tool is spawned with `detached: true`
// so it leads its own process group, and signalling -pid reaches everything it started. On
// Windows, taskkill /T walks the tree.
import { spawn, type ChildProcess } from 'node:child_process';
import { win32 } from 'node:path';

export const DETACHED = process.platform !== 'win32';

export function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    const taskkill = win32.join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32',
      'taskkill.exe',
    );
    spawn(taskkill, ['/pid', String(pid), '/T', '/F'], {
      shell: false,
      windowsHide: true,
      stdio: 'ignore',
    }).on('error', () => undefined);
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // the whole group is already gone
  }
}
