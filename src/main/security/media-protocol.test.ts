import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createMediaProtocolHandler, parseRange, type MediaTarget } from './media-protocol';

const dir = mkdtempSync(join(tmpdir(), 'nusic-media-'));
const root = join(dir, 'library');
mkdirSync(root);
const bytes = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
writeFileSync(join(root, 'a.mp3'), bytes);
writeFileSync(join(dir, 'secret.txt'), 'outside');
symlinkSync(join(dir, 'secret.txt'), join(root, 'link.mp3'));

const files: Record<string, MediaTarget> = {
  '1': { path: join(root, 'a.mp3'), root },
  '2': { path: join(root, '../secret.txt'), root },
  '3': { path: join(root, 'link.mp3'), root },
  '4': { path: root, root: dir },
};
const ORIGIN = 'nusic-app://nusic';
const handler = createMediaProtocolHandler(
  (kind, id) => (kind === 'track' ? (files[id] ?? null) : null),
  () => new Set([ORIGIN]),
);
const get = (url: string, headers: Record<string, string> = {}): Promise<Response> =>
  handler(new Request(url, { headers }));

describe('nusic-media protocol', () => {
  it('serves a known track in full with CORS for allowed origins', async () => {
    const res = await get('nusic-media://track/1', { Origin: ORIGIN });
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(res.headers.get('Vary')).toBe('Origin');
    expect(res.headers.get('Content-Type')).toBe('audio/mpeg');
    expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);
  });

  it('answers Range requests with 206 and the right bytes', async () => {
    const res = await get('nusic-media://track/1', { Range: 'bytes=100-199' });
    expect(res.status).toBe(206);
    expect(res.headers.get('Content-Range')).toBe('bytes 100-199/1000');
    expect(res.headers.get('Content-Length')).toBe('100');
    expect(Buffer.from(await res.arrayBuffer()).equals(bytes.subarray(100, 200))).toBe(true);
  });

  it('answers open-ended and suffix ranges', async () => {
    const open = await get('nusic-media://track/1', { Range: 'bytes=990-' });
    expect(open.headers.get('Content-Range')).toBe('bytes 990-999/1000');
    expect((await open.arrayBuffer()).byteLength).toBe(10);
    const suffix = await get('nusic-media://track/1', { Range: 'bytes=-5' });
    expect(suffix.headers.get('Content-Range')).toBe('bytes 995-999/1000');
  });

  it('rejects unsatisfiable ranges with 416', async () => {
    const res = await get('nusic-media://track/1', { Range: 'bytes=5000-' });
    expect(res.status).toBe(416);
    expect(res.headers.get('Content-Range')).toBe('bytes */1000');
  });

  it('refuses unknown IDs, unknown kinds and traversal', async () => {
    for (const url of [
      'nusic-media://track/999',
      'nusic-media://evil/1',
      'nusic-media://track/..%2F..%2Fetc%2Fpasswd',
      'nusic-media://track/../../etc/passwd',
      'nusic-media://track/1%00',
    ]) {
      expect((await get(url)).status, url).toBe(404);
    }
  });

  it('refuses files that resolve outside their root, including through symlinks', async () => {
    expect((await get('nusic-media://track/2')).status).toBe(404);
    expect((await get('nusic-media://track/3')).status).toBe(404);
    expect((await get('nusic-media://track/4')).status).toBe(404);
  });

  it('does not grant CORS to other origins', async () => {
    const res = await get('nusic-media://track/1', { Origin: 'https://evil.example' });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});

describe('parseRange', () => {
  it('always yields an in-bounds range or a refusal', () => {
    fc.assert(
      fc.property(fc.string(), fc.nat(10_000), (header, size) => {
        const r = parseRange(`bytes=${header}`, size);
        if (r === null || r === 'invalid') return;
        expect(r.start).toBeGreaterThanOrEqual(0);
        expect(r.end).toBeLessThan(size);
        expect(r.start).toBeLessThanOrEqual(r.end);
      }),
    );
  });
});
