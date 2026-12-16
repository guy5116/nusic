import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ok } from '../../shared/result';
import type { NetClient, NetRequest } from '../net/client';
import { createThumbs } from './thumbs';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

function client(body: Uint8Array | null): { http: Pick<NetClient, 'request'>; seen: NetRequest[] } {
  const seen: NetRequest[] = [];
  return {
    seen,
    http: {
      request: (req) => {
        seen.push(req);
        return Promise.resolve(
          body
            ? ok({ status: 200, headers: {}, body })
            : {
                ok: false as const,
                error: { code: 'NET_STATUS', messageKey: 'error.net.status', status: 404 },
              },
        );
      },
    },
  };
}

describe('preview thumbnails', () => {
  it('fetch through the client as thumbnails and serve as nusic-media URLs', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'nusic-thumbs-')), 'thumbs');
    const { http, seen } = client(JPEG);
    const thumbs = createThumbs(http, dir);
    const url = await thumbs.cache('https://i.ytimg.com/vi/x/hqdefault.jpg');
    expect(seen.map((r) => [r.purpose, r.maxBytes])).toEqual([['thumbnail', 5 * 1024 * 1024]]);
    const id = url?.replace('nusic-media://thumb/', '') ?? '';
    expect(id).toMatch(/^[0-9a-f]{64}\/jpg$/);
    const target = thumbs.resolve(id);
    expect(target && readFileSync(target.path)).toEqual(Buffer.from(JPEG));
  });

  it('keep nothing that is not an image, or did not arrive', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'nusic-thumbs-')), 'thumbs');
    expect(
      await createThumbs(client(new TextEncoder().encode('<svg/>')).http, dir).cache(
        'https://i.ytimg.com/a',
      ),
    ).toBeNull();
    expect(await createThumbs(client(null).http, dir).cache('https://i.ytimg.com/a')).toBeNull();
    expect(existsSync(dir)).toBe(false);
  });

  it('resolve only their own IDs', () => {
    const thumbs = createThumbs(client(null).http, '/t');
    for (const id of ['../x/jpg', `${'a'.repeat(64)}/svg`, 'a/jpg', 'a'.repeat(64)])
      expect(thumbs.resolve(id)).toBeNull();
  });
});
