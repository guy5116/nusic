// Files the user picked for the look of the app, read bounded and watched live: the desktop palette
// (phase-6 §6.3) and the user's stylesheet (§6.4). Reading that one file is the only access
// involved, and its path never leaves main: windows get its name and what was read from it.
import { open, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { watch as watchPath, type FSWatcher } from 'chokidar';
import { CSS_MAX_BYTES, cssProblem, type UserCss } from '../../shared/theme/css';
import { logger } from '../util/logger';

const log = logger('watched-file');

/** Changes closer together than this are read once: an editor's or pywal's write in parts. */
const SETTLE_MS = 40;

export interface WatchedFile<V> {
  view(): V;
  /** Watches `path` (null stops); resolves after the first read. */
  watch(path: string | null): Promise<V>;
  close(): Promise<void>;
}

/**
 * Reads the chosen file now and after every change (renames over it count, which is how editors
 * and pywal write). `read` never throws; it gets the last view when that was of the same file, so
 * a half-written or refused file can keep the last good contents.
 */
export function watchFile<V>(
  empty: V,
  read: (path: string, last: V | null) => Promise<V>,
  publish: (view: V) => void,
): WatchedFile<V> {
  let view = empty;
  let watcher: FSWatcher | undefined;
  let current: string | null = null;
  let timer: NodeJS.Timeout | undefined;
  /** The file whose contents `view` holds. */
  let shown: string | null = null;
  let reads = 0;
  const reread = async (path: string): Promise<void> => {
    const n = ++reads;
    const next = await read(path, shown === path ? view : null);
    // Stopped, replaced, or overtaken by a later read while reading.
    if (current !== path || n !== reads) return;
    shown = path;
    view = next;
    publish(view);
  };

  return {
    view: () => view,
    async watch(path) {
      clearTimeout(timer);
      // Swapped before any await, so two calls in a row can't leave a watcher running.
      const old = watcher;
      watcher = undefined;
      current = path;
      if (path === null) {
        shown = null;
        view = empty;
        publish(view);
        await old?.close();
        return view;
      }
      await old?.close();
      if (current !== path) return view;
      watcher = watchPath(path, { ignoreInitial: true });
      watcher.on('all', () => {
        clearTimeout(timer);
        timer = setTimeout(() => void reread(path), SETTLE_MS);
      });
      watcher.on('error', (e: unknown) => {
        log.warn('watch failed', (e as NodeJS.ErrnoException).code ?? 'unknown');
      });
      await reread(path);
      return view;
    },
    async close() {
      clearTimeout(timer);
      await watcher?.close();
    },
  };
}

/**
 * A regular file's bytes, read through one handle and never past `max` (it may grow while read);
 * null when it is over. A pipe or a device throws before it is opened.
 */
export async function readCappedBytes(path: string, max: number): Promise<Buffer | null> {
  if (!(await stat(path)).isFile()) throw new Error('not a file');
  const fh = await open(path, 'r');
  try {
    const info = await fh.stat();
    if (!info.isFile()) throw new Error('not a file');
    if (info.size > max) return null;
    const buf = Buffer.alloc(max + 1);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return bytesRead > max ? null : buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

/** `readCappedBytes` as UTF-8 text. */
export async function readCapped(path: string, max: number): Promise<string | null> {
  return (await readCappedBytes(path, max))?.toString('utf8') ?? null;
}

export const NO_USER_CSS: UserCss = { name: null, css: null, problem: null };

/** The user's stylesheet (phase-6 §6.4): live, checked, the last text that passed kept. */
export function createUserCss(publish: (view: UserCss) => void): WatchedFile<UserCss> {
  return watchFile<UserCss>(
    NO_USER_CSS,
    async (path, last) => {
      let problem: UserCss['problem'];
      let css = last?.css ?? null;
      try {
        const text = await readCapped(path, CSS_MAX_BYTES);
        problem = text === null ? 'size' : cssProblem(text);
        if (problem === null) css = text;
      } catch {
        problem = 'unreadable';
      }
      return { name: basename(path), css, problem };
    },
    publish,
  );
}
