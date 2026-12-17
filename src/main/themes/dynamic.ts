// Dynamic color in main (phase-6 §6.3): each cover's palette, extracted once by the tasks window
// from its 64 px thumbnail (main never decodes an image), and the desktop palette file the user
// picked, read and watched. Reading that one file is the only access involved.
import { readFile, stat } from 'node:fs/promises';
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

  const read = async (path: string): Promise<void> => {
    let problem: DesktopPalette['problem'] = null;
    let colors = view.name === basename(path) ? view.colors : {};
    try {
      if ((await stat(path)).size > PALETTE_FILE_MAX_BYTES) problem = 'size';
      else {
        const parsed = readPaletteFile(await readFile(path, 'utf8'), path);
        if (parsed) colors = parsed;
        else problem = 'format';
      }
    } catch {
      problem = 'unreadable';
    }
    if (current !== path) return; // stopped or replaced while reading
    // A half-written file keeps the colors of the last good read.
    view = { name: basename(path), colors, problem };
    publish(view);
  };

  return {
    view: () => view,
    async watch(path) {
      clearTimeout(timer);
      await watcher?.close();
      watcher = undefined;
      current = path;
      if (path === null) {
        view = { name: null, colors: {}, problem: null };
        publish(view);
        return view;
      }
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
