// Watching library roots (phase-1 §1.1, platform-notes.md §Files): chokidar, debounced into an
// incremental rescan of the root. Network mounts, and roots where the OS watch limit is hit,
// fall back to a periodic rescan; Diagnostics says which and why.
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import { isAudioName } from '../../shared/scanner-protocol';
import { logger } from '../util/logger';
import { isInside } from '../util/paths';

const log = logger('watch');
const QUIET_MS = 2000;
const MAX_WAIT_MS = 30_000;
export const PERIODIC_MS = 15 * 60_000;

export type WatchStatus =
  { mode: 'native' } | { mode: 'periodic'; reason: 'network' | 'limit' } | { mode: 'off' };

const NETWORK_FS = new Set([
  'nfs',
  'nfs4',
  'cifs',
  'smb3',
  'smbfs',
  '9p',
  'afs',
  'ceph',
  'glusterfs',
  'davfs',
  'fuse.sshfs',
  'fuse.rclone',
  'fuse.gvfsd-fuse',
  'fuse.s3fs',
]);

/** Parses /proc/self/mounts text: is `path` on a network filesystem? */
export function onNetworkMount(mounts: string, path: string): boolean {
  let best = { len: -1, fs: '' };
  for (const line of mounts.split('\n')) {
    const [, rawPoint, fs] = line.split(' ');
    if (!rawPoint || !fs) continue;
    const point = rawPoint.replace(/\\([0-7]{3})/g, (_m, o: string) =>
      String.fromCharCode(parseInt(o, 8)),
    );
    if ((point === path || isInside(path, point)) && point.length > best.len)
      best = { len: point.length, fs };
  }
  return NETWORK_FS.has(best.fs);
}

async function isNetworkPath(path: string): Promise<boolean> {
  if (process.platform === 'win32') return path.startsWith('\\\\'); // UNC share
  if (process.platform !== 'linux') return false; // ponytail: macOS best-effort, watches natively
  try {
    return onNetworkMount(await readFile('/proc/self/mounts', 'utf8'), path);
  } catch {
    return false;
  }
}

interface Entry {
  watcher?: FSWatcher;
  periodic?: NodeJS.Timeout;
  debounce?: NodeJS.Timeout;
  firstEvent?: number;
  status: WatchStatus;
}

export class RootWatcher {
  private readonly entries = new Map<number, Entry>();

  constructor(private readonly onChange: (rootId: number) => void) {}

  status(rootId: number): WatchStatus {
    return this.entries.get(rootId)?.status ?? { mode: 'off' };
  }

  /** Watches exactly these roots: new ones are added, gone ones closed. */
  async sync(roots: readonly { id: number; path: string }[]): Promise<void> {
    const keep = new Set(roots.map((r) => r.id));
    for (const id of [...this.entries.keys()]) if (!keep.has(id)) this.unwatch(id);
    for (const r of roots) if (!this.entries.has(r.id)) await this.add(r.id, r.path);
  }

  close(): void {
    for (const id of [...this.entries.keys()]) this.unwatch(id);
  }

  private async add(id: number, path: string): Promise<void> {
    const entry: Entry = { status: { mode: 'native' } };
    this.entries.set(id, entry);
    if (await isNetworkPath(path)) {
      this.periodic(id, entry, 'network');
      return;
    }
    const watcher = watch(path, {
      ignoreInitial: true,
      followSymlinks: false, // the scanner decides which links stay inside the root
      // Same rules as the walk: audio files only, no dot-folders.
      ignored: (p, stats) =>
        (p !== path && basename(p).startsWith('.')) ||
        ((stats?.isFile() ?? false) && !isAudioName(p)),
    });
    entry.watcher = watcher;
    watcher.on('all', () => {
      this.changed(id, entry);
    });
    watcher.on('error', (e: unknown) => {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOSPC' || code === 'EMFILE') {
        log.warn('watch limit reached; falling back to periodic rescans', code);
        void watcher.close();
        delete entry.watcher;
        this.periodic(id, entry, 'limit');
      } else log.warn('watcher error', code ?? 'unknown');
    });
  }

  private periodic(id: number, entry: Entry, reason: 'network' | 'limit'): void {
    entry.status = { mode: 'periodic', reason };
    entry.periodic = setInterval(() => {
      this.onChange(id);
    }, PERIODIC_MS);
    entry.periodic.unref();
  }

  private changed(id: number, entry: Entry): void {
    const now = Date.now();
    entry.firstEvent ??= now;
    clearTimeout(entry.debounce);
    const fire = (): void => {
      delete entry.firstEvent;
      this.onChange(id);
    };
    // Settle after a quiet moment, but never wait forever during a long copy.
    if (now - entry.firstEvent >= MAX_WAIT_MS) fire();
    else entry.debounce = setTimeout(fire, QUIET_MS);
  }

  private unwatch(id: number): void {
    const e = this.entries.get(id);
    if (!e) return;
    clearTimeout(e.debounce);
    clearInterval(e.periodic);
    void e.watcher?.close();
    this.entries.delete(id);
  }
}
