// Dynamic color in main (phase-6 §6.3): each cover's palette, extracted once by the tasks window
// from its 64 px thumbnail (main never decodes an image), and the desktop palette file the user
// picked, read and watched. Reading that one file is the only access involved.
import { open, readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import type { SwatchResult } from '../../shared/covers';
import type { Swatch } from '../../shared/theme/art';
import {
  PALETTE_FILE_MAX_BYTES,
  readPaletteFile,
  type DesktopPalette,
} from '../../shared/theme/desktop';
import { logger } from '../util/logger';

const log = logger('dynamic-color');

/** Covers whose palettes are kept; a session rarely plays more albums than this. */
const KEPT = 256;

/**
 * A cover's palette by hash. A cover with no thumbnail yet is asked about again next time; one
 * the tasks window couldn't read (or crashed on) stays null for the session.
 */
export function createCoverPalettes(
  coversDir: string,
  extract: (bytes: Uint8Array) => Promise<SwatchResult>,
): (hash: string) => Promise<Swatch[] | null> {
  const kept = new Map<string, Promise<Swatch[] | null>>();
  const load = async (hash: string): Promise<Swatch[] | null> => {
    let bytes: Uint8Array;
    try {
      bytes = await readFile(join(coversDir, `${hash}.64.webp`));
    } catch {
      kept.delete(hash);
      return null;
    }
    const r = await extract(bytes).catch(() => null);
    if (!r)
      kept.delete(hash); // the tasks window didn't start: try again later
    else if (!r.ok) log.warn('cover palette failed', r.reason);
    return r?.ok ? r.swatches : null;
  };
  return (hash) => {
    let p = kept.get(hash);
    if (!p) {
      p = load(hash);
      kept.set(hash, p);
      const oldest = kept.keys().next().value;
      if (kept.size > KEPT && oldest !== undefined) kept.delete(oldest);
    }
    return p;
  };
}

/** Changes closer together than this are read once: an editor's or pywal's write in parts. */
const SETTLE_MS = 40;

export interface DesktopPaletteSync {
  view(): DesktopPalette;
  /** Watches `path` (null stops); resolves after the first read. */
  watch(path: string | null): Promise<DesktopPalette>;
  close(): Promise<void>;
}

export function createDesktopPalette(publish: (view: DesktopPalette) => void): DesktopPaletteSync {
  let view: DesktopPalette = { name: null, colors: {}, problem: null };
  let watcher: FSWatcher | undefined;
  let current: string | null = null;
  let timer: NodeJS.Timeout | undefined;

  /** The file whose colors `view` holds. */
  let shown: string | null = null;
  let reads = 0;
  const read = async (path: string): Promise<void> => {
    const n = ++reads;
    let problem: DesktopPalette['problem'] = null;
    let colors = shown === path ? view.colors : {};
    try {
      const text = await readCapped(path);
      const parsed = text === null ? null : readPaletteFile(text, path);
      if (text === null) problem = 'size';
      else if (parsed) colors = parsed;
      else problem = 'format';
    } catch {
      problem = 'unreadable';
    }
    // Stopped, replaced, or overtaken by a later read while reading.
    if (current !== path || n !== reads) return;
    // A half-written file keeps the colors of the last good read.
    shown = path;
    view = { name: basename(path), colors, problem };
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
        view = { name: null, colors: {}, problem: null };
        publish(view);
        await old?.close();
        return view;
      }
      await old?.close();
      if (current !== path) return view;
      watcher = watch(path, { ignoreInitial: true });
      watcher.on('all', () => {
        clearTimeout(timer);
        timer = setTimeout(() => void read(path), SETTLE_MS);
      });
      watcher.on('error', (e: unknown) => {
        log.warn('palette file watch failed', (e as NodeJS.ErrnoException).code ?? 'unknown');
      });
      await read(path);
      return view;
    },
    async close() {
      clearTimeout(timer);
      await watcher?.close();
    },
  };
}

/**
 * A regular file's text, read through one handle and never past the limit (it may grow while
 * read); null when it is over. A pipe or a device throws before it is opened.
 */
async function readCapped(path: string): Promise<string | null> {
  if (!(await stat(path)).isFile()) throw new Error('not a file');
  const fh = await open(path, 'r');
  try {
    const info = await fh.stat();
    if (!info.isFile()) throw new Error('not a file');
    if (info.size > PALETTE_FILE_MAX_BYTES) return null;
    const buf = Buffer.alloc(PALETTE_FILE_MAX_BYTES + 1);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return bytesRead > PALETTE_FILE_MAX_BYTES ? null : buf.toString('utf8', 0, bytesRead);
  } finally {
    await fh.close();
  }
}
