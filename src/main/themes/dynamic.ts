// Dynamic color in main (phase-6 §6.3): each cover's palette, extracted once by the tasks window
// from its 64 px thumbnail (main never decodes an image), and the desktop palette file the user
// picked, read and watched. Reading that one file is the only access involved.
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { SwatchResult } from '../../shared/covers';
import type { Swatch } from '../../shared/theme/art';
import {
  PALETTE_FILE_MAX_BYTES,
  readPaletteFile,
  type DesktopPalette,
} from '../../shared/theme/desktop';
import { coverFile } from '../library/covers';
import { logger } from '../util/logger';
import { readCapped, watchFile, type WatchedFile } from './watched';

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
    const file = coverFile(coversDir, hash, '.64.webp');
    let bytes: Uint8Array;
    try {
      if (file === null) throw new Error('not a cover hash');
      bytes = await readFile(file);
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

export type DesktopPaletteSync = WatchedFile<DesktopPalette>;

export function createDesktopPalette(publish: (view: DesktopPalette) => void): DesktopPaletteSync {
  return watchFile<DesktopPalette>(
    { name: null, colors: {}, problem: null },
    async (path, last) => {
      let problem: DesktopPalette['problem'] = null;
      let colors = last?.colors ?? {};
      try {
        const text = await readCapped(path, PALETTE_FILE_MAX_BYTES);
        const parsed = text === null ? null : readPaletteFile(text, path);
        if (text === null) problem = 'size';
        else if (parsed) colors = parsed;
        else problem = 'format';
      } catch {
        problem = 'unreadable';
      }
      return { name: basename(path), colors, problem };
    },
    publish,
  );
}
