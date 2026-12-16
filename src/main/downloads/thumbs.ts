// Preview-card thumbnails (phase-2 §2.5). Fetched through the HTTP client from the thumbnail
// hosts only (services.md), kept only if their magic bytes say image, and served to the UI as
// `nusic-media://thumb/<hash>/<ext>`: no remote URL ever reaches a renderer. Main never decodes
// them. They are for the open import sheet only, so the folder is emptied at every launch.
import { createHash } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { imageMime } from '../../shared/covers';
import type { MediaTarget } from '../security/media-protocol';
import type { NetClient } from '../net/client';
import { writeFileAtomic } from '../util/atomic';
import { logger } from '../util/logger';

const log = logger('downloads');

/** services.md: remote thumbnails have a 5 MB cap. */
const MAX_BYTES = 5 * 1024 * 1024;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' };
const ID = /^([0-9a-f]{64})\/(jpg|png|gif|webp)$/;

export interface Thumbs {
  /** The thumbnail's `nusic-media://` URL, or null when it couldn't be fetched or isn't an image. */
  cache(url: string): Promise<string | null>;
  /** The protocol handler's lookup for `thumb/<id>`. */
  resolve(id: string): MediaTarget | null;
}

export function createThumbs(http: Pick<NetClient, 'request'>, dir: string): Thumbs {
  const cleared = rm(dir, { recursive: true, force: true }).catch(() => undefined);
  return {
    async cache(url) {
      const r = await http.request({
        url,
        purpose: 'thumbnail',
        maxBytes: MAX_BYTES,
        timeoutMs: 15_000,
        retries: 1,
      });
      if (!r.ok) return null;
      const mime = imageMime(r.value.body);
      if (!mime) return null;
      const hash = createHash('sha256').update(r.value.body).digest('hex');
      try {
        await cleared;
        await mkdir(dir, { recursive: true });
        await writeFileAtomic(join(dir, `${hash}.${EXT[mime]}`), r.value.body);
      } catch (e) {
        log.warn('a preview thumbnail could not be cached', e);
        return null;
      }
      return `nusic-media://thumb/${hash}/${EXT[mime]}`;
    },
    resolve(id) {
      const m = ID.exec(id);
      return m ? { path: join(dir, `${m[1] ?? ''}.${m[2] ?? ''}`), root: dir } : null;
    },
  };
}
