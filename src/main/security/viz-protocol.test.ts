import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_ORIGIN, VIZ_ORIGIN } from '../../shared/constants';
import { createVizProtocolHandler } from './viz-protocol';

const dir = mkdtempSync(join(tmpdir(), 'nusic-viz-proto-'));
for (const d of ['viz', 'assets', 'renderer']) mkdirSync(join(dir, d));
writeFileSync(
  join(dir, 'viz', 'index.html'),
  '<script type="module" crossorigin src="../assets/viz-1.js"></script>',
);
writeFileSync(join(dir, 'assets', 'viz-1.js'), 'import { z } from "./zod-2.js";');
writeFileSync(join(dir, 'assets', 'zod-2.js'), 'export const z = 1;');
writeFileSync(join(dir, 'assets', 'ui-3.js'), 'the UI');
writeFileSync(join(dir, 'renderer', 'index.html'), 'the UI page');
const handle = createVizProtocolHandler(dir, () => new Set([APP_ORIGIN]));
const get = (path: string, init?: RequestInit): Promise<Response> =>
  handle(new Request(`${VIZ_ORIGIN}${path}`, init));

describe('nusic-viz:// handler', () => {
  it('serves the frame page and what it loads, with the frame CSP', async () => {
    const page = await get('/');
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(page.headers.get('content-security-policy')).toContain("'unsafe-eval'");
    expect(page.headers.get('content-security-policy')).toContain(`frame-ancestors ${APP_ORIGIN}`);
    expect(page.headers.get('x-content-type-options')).toBe('nosniff');
    for (const js of ['/assets/viz-1.js', '/assets/zod-2.js']) {
      const res = await get(js);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('javascript');
    }
  });

  it.each([
    '/assets/ui-3.js',
    '/renderer/index.html',
    '/viz/index.html',
    '/../renderer/index.html',
    '/%2e%2e/renderer/index.html',
    '/assets/..%2frenderer%2findex.html',
    '/assets/%5c..%5crenderer%5cindex.html',
  ])('refuses %s', async (path) => {
    expect((await get(path)).status).toBe(404);
  });

  it('refuses other hosts and methods', async () => {
    expect((await handle(new Request('nusic-viz://other/'))).status).toBe(404);
    expect((await get('/', { method: 'POST', body: 'x' })).status).toBe(404);
  });
});
