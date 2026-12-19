// Watching library roots (phase-1 §1.1, platform-notes.md §Files): chokidar, debounced into an
// incremental rescan of the root. Network mounts, and roots where the OS watch limit is hit,
// fall back to a periodic rescan; Diagnostics says which and why. `library.watch` can ask for the
// periodic rescan everywhere, or for none (ADR-563). Each root is also checked every 30 s for a
// drive being unplugged or plugged back in, which no watcher reports.
import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import { isCoverFileName } from '../../shared/covers';
import type { LibraryWatch } from '../../shared/library';
import { isAudioName, isLrcName, isSkippedDirName } from '../../shared/scanner-protocol';
import { logger } from '../util/logger';
import { isInside } from '../util/paths';

const log = logger('watch');
const QUIET_MS = 2000;
const MAX_WAIT_MS = 30_000;
export const PERIODIC_MS = 15 * 60_000;
const REACH_POLL_MS = 30_000;

export type WatchStatus =
  | { mode: 'native' }
  | { mode: 'periodic'; reason: 'network' | 'limit' | 'setting' }
  | { mode: 'off'; reason?: 'setting' };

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

export async function isNetworkPath(path: string): Promise<boolean> {
  if (process.platform === 'win32') return path.startsWith('\\\\'); // UNC share
  if (process.platform !== 'linux') return false; // ponytail: macOS best-effort, watches natively
  try {
    return onNetworkMount(await readFile('/proc/self/mounts', 'utf8'), path);
  } catch {
    return false;
  }
}

/** Which folder the root path is now: changes when a drive is unplugged or mounted over it. */
async function identity(path: string): Promise<string | null> {
  try {
    const st = await stat(path);
    return st.isDirectory() ? `${String(st.dev)}:${String(st.ino)}` : null;
  } catch {
    return null;
  }
}

interface Entry {
  identity?: string | null;
  poll?: NodeJS.Timeout;
  checking?: boolean;
  watcher?: FSWatcher;
  periodic?: NodeJS.Timeout;
  debounce?: NodeJS.Timeout;
  firstEvent?: number;
  status: WatchStatus;
}

export class RootWatcher {
  private readonly entries = new Map<number, Entry>();

  constructor(
    private readonly onChange: (rootId: number) => void,
    private readonly pollMs = REACH_POLL_MS,
    /** The `library.watch` setting, read whenever a root is (re)watched. */
    private readonly wanted: () => LibraryWatch = () => 'watch',
  ) {}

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

  /** `library.watch` changed: every root is watched again the new way. */
  async rewatch(roots: readonly { id: number; path: string }[]): Promise<void> {
    this.close();
    await this.sync(roots);
  }

  private async add(id: number, path: string): Promise<void> {
    const entry: Entry = { status: { mode: 'native' } };
    this.entries.set(id, entry);
    entry.identity = await identity(path);
    if (this.entries.get(id) !== entry) return; // unwatched meanwhile
    entry.poll = setInterval(() => void this.recheck(id, path, entry), this.pollMs);
    entry.poll.unref();
    if (entry.identity === null) {
      entry.status = { mode: 'off' }; // not there now; the poll notices when it is back
      return;
    }
    const wanted = this.wanted();
    if (wanted === 'manual') {
      entry.status = { mode: 'off', reason: 'setting' };
      return;
    }
    if (wanted === 'rescan') {
      this.periodic(id, entry, 'setting');
      return;
    }
    if (await isNetworkPath(path)) {
      this.periodic(id, entry, 'network');
      return;
    }
    if (this.entries.get(id) !== entry) return;
    const watcher = watch(path, {
      ignoreInitial: true,
      followSymlinks: false, // the scanner decides which links stay inside the root
      // Same rules as the walk: audio files, their .lrc lyrics and folder covers only, no
      // dot-folders or recycle bins.
      ignored: (p, stats) =>
        (p !== path && isSkippedDirName(basename(p))) ||
        ((stats?.isFile() ?? false) &&
          !isAudioName(p) &&
          !isLrcName(p) &&
          !isCoverFileName(basename(p))),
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

  /** A root that appeared, vanished or was remounted is watched afresh and rescanned. */
  private async recheck(id: number, path: string, entry: Entry): Promise<void> {
    if (entry.checking) return; // a stat stuck on a dead mount holds one thread, not more
    entry.checking = true;
    const now = await identity(path);
    entry.checking = false;
    if (now === entry.identity || this.entries.get(id) !== entry) return;
    log.info(now === null ? 'a library folder went away' : 'a library folder is back');
    this.unwatch(id);
    await this.add(id, path);
    this.onChange(id); // restores its tracks, or marks them missing
  }

  private periodic(id: number, entry: Entry, reason: 'network' | 'limit' | 'setting'): void {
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
    clearInterval(e.poll);
    void e.watcher?.close();
    this.entries.delete(id);
  }
}
