// Main ↔ tasks window for cover thumbnails (architecture.md §1, §10; ADR-057). One cover at a
// time. The tasks window decodes untrusted bytes, so its answer is validated by the IPC router
// (zod, `covers.done`) and only accepted for the cover main is waiting on.
import { randomUUID } from 'node:crypto';
import type { ArtResult, CoverResult } from '../../shared/covers';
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

const art = new Map<string, (r: ArtResult) => void>();

/**
 * Has the tasks window crop a download's thumbnail to a square JPEG (phase-2 §2.4 step 4).
 * Several can be in flight, one per running download. A crash or a hang ends in `crashed` or
 * `timeout`; rejects only when the window could not be started.
 */
export async function squareArt(bytes: Uint8Array): Promise<ArtResult> {
  const win = await tasksWindow();
  if (win.isDestroyed()) throw new Error('tasks window closed before use');
  const id = randomUUID();
  return new Promise((resolve) => {
    const finish = (r: ArtResult): void => {
      clearTimeout(timer);
      win.off('closed', gone);
      art.delete(id);
      resolve(r);
    };
    const gone = (): void => {
      finish({ id, ok: false, reason: 'crashed' });
    };
    // ponytail: one tasks window for covers and art, so a hung crop that is destroyed here also
    // fails a library cover decoding at that moment (marked failed, ADR-057); give art its own
    // window if that is ever seen. Both inputs pass the 10,000 px header check first.
    const timer = setTimeout(() => {
      finish({ id, ok: false, reason: 'timeout' });
      win.destroy();
    }, DECODE_TIMEOUT_MS);
    win.once('closed', gone);
    art.set(id, finish);
    win.webContents.send(EVENT_CHANNEL, 'art.square', { id, bytes });
  });
}

/** The tasks window's `art.done`, already validated by the router. */
export function artSquared(result: ArtResult): void {
  art.get(result.id)?.(result);
}
