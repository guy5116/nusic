// Main ↔ tasks window for cover thumbnails (architecture.md §1, §10; ADR-057), one cover at a
// time, and for download art, cover palettes and Rewind's cards (ADR-515), several at once. The tasks window decodes
// untrusted bytes, so its answers are validated by the IPC router (zod) and only accepted for a
// request main is waiting on.
import { randomUUID } from 'node:crypto';
import type { ArtResult, CoverResult, SwatchResult } from '../../shared/covers';
import type { Rewind, RewindImages } from '../../shared/rewind';
import { EVENT_CHANNEL } from '../../shared/ipc/contract';
import { tasksWindow } from './create';

const DECODE_TIMEOUT_MS = 30_000;
let waiting: { hash: string; finish: (r: CoverResult) => void } | undefined;

/**
 * Sends one original to the tasks window. A crash (a decompression bomb, say) or a hang ends in
 * `crashed` or `timeout`, so the cover is marked failed instead of retried. Rejects only when
 * the window could not be started.
 */
export async function decodeCover(hash: string, bytes: Uint8Array): Promise<CoverResult> {
  const win = await tasksWindow();
  if (win.isDestroyed()) throw new Error('tasks window closed before use');
  return new Promise((resolve) => {
    const finish = (r: CoverResult): void => {
      clearTimeout(timer);
      win.off('closed', gone);
      waiting = undefined;
      resolve(r);
    };
    // The window is destroyed when its renderer dies (create.ts) and recreated on next use.
    const gone = (): void => {
      finish({ hash, ok: false, reason: 'crashed' });
    };
    const timer = setTimeout(() => {
      finish({ hash, ok: false, reason: 'timeout' });
      win.destroy();
    }, DECODE_TIMEOUT_MS);
    win.once('closed', gone);
    waiting = { hash, finish };
    win.webContents.send(EVENT_CHANNEL, 'covers.decode', { hash, bytes });
  });
}

/** The tasks window's `covers.done`, already validated by the router. */
export function coverDecoded(result: CoverResult): void {
  if (waiting?.hash === result.hash) waiting.finish(result);
}

type Answer = ArtResult | SwatchResult | RewindImages;
type Asked = 'art.square' | 'covers.swatches' | 'rewind.render';
/** Requests in flight together, by ID: download art and cover palettes. */
const inFlight = new Map<string, { event: string; finish: (r: Answer) => void }>();

/**
 * Sends one request under a fresh ID and waits for its answer. A crash or a hang ends in
 * `crashed` or `timeout`; rejects only when the tasks window could not be started.
 */
async function ask<R extends Answer>(
  event: Asked,
  payload: { bytes: Uint8Array } | { rewind: Rewind },
  failed: (id: string, reason: 'crashed' | 'timeout') => R,
): Promise<R> {
  const win = await tasksWindow();
  if (win.isDestroyed()) throw new Error('tasks window closed before use');
  const id = randomUUID();
  return new Promise((resolve) => {
    const finish = (r: R): void => {
      clearTimeout(timer);
      win.off('closed', gone);
      inFlight.delete(id);
      resolve(r);
    };
    const gone = (): void => {
      finish(failed(id, 'crashed'));
    };
    // ponytail: one tasks window for everything, so a hung request that is destroyed here also
    // fails a library cover decoding at that moment (marked failed, ADR-057); give each its own
    // window if that is ever seen. Every input passes the 10,000 px header check first.
    const timer = setTimeout(() => {
      finish(failed(id, 'timeout'));
      win.destroy();
    }, DECODE_TIMEOUT_MS);
    win.once('closed', gone);
    inFlight.set(id, { event, finish: finish as (r: Answer) => void });
    win.webContents.send(EVENT_CHANNEL, event, { id, ...payload });
  });
}

/** Has the tasks window crop a download's thumbnail to a square JPEG (phase-2 §2.4 step 4). */
export function squareArt(bytes: Uint8Array): Promise<ArtResult> {
  return ask('art.square', { bytes }, (id, reason) => ({ id, ok: false, reason }));
}

/** The k-means palette of a cover's 64 px thumbnail, for dynamic color (phase-6 §6.3). */
export function coverSwatches(bytes: Uint8Array): Promise<SwatchResult> {
  return ask('covers.swatches', { bytes }, (id, reason) => ({ id, ok: false, reason }));
}

/** Has the tasks window draw a year's Rewind cards as PNGs (phase-7 §7.6, ADR-515). */
export function drawRewind(rewind: Rewind): Promise<RewindImages> {
  return ask('rewind.render', { rewind }, (id) => ({ id, ok: false }));
}

/** The tasks window's `art.done`, `swatches.done` or `rewind.done`, validated by the router. */
export function answered(asked: Asked, result: Answer): void {
  const req = inFlight.get(result.id);
  if (req?.event === asked) req.finish(result);
}
