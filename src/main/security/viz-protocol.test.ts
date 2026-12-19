import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_ORIGIN, SKIN_ORIGIN, VIZ_ORIGIN } from '../../shared/constants';
import { createVizProtocolHandler } from './viz-protocol';

const dir = mkdtempSync(join(tmpdir(), 'nusic-viz-proto-'));
for (const d of ['viz', 'skin', 'assets', 'renderer', 'skins']) mkdirSync(join(dir, d));
writeFileSync(
  join(dir, 'viz', 'index.html'),
  '<script type="module" crossorigin src="../assets/viz-1.js"></script>',
);
writeFileSync(join(dir, 'assets', 'viz-1.js'), 'import { z } from "./zod-2.js";');
writeFileSync(join(dir, 'assets', 'zod-2.js'), 'export const z = 1;');
writeFileSync(join(dir, 'assets', 'ui-3.js'), 'the UI');
writeFileSync(join(dir, 'renderer', 'index.html'), 'the UI page');
writeFileSync(
  join(dir, 'skin', 'index.html'),
  '<script type="module" src="../assets/skin-4.js"></script>',
);
writeFileSync(join(dir, 'assets', 'skin-4.js'), 'webamp');
const SKIN = 'a'.repeat(64);
writeFileSync(join(dir, 'skins', `${SKIN}.wsz`), 'PK skin');
const handle = createVizProtocolHandler(
  dir,
  () => new Set([APP_ORIGIN]),
  (id) => (id === SKIN || id === 'b'.repeat(64) ? join(dir, 'skins', `${id}.wsz`) : null),
);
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

describe('nusic-viz://skin', () => {
  const skin = (path: string): Promise<Response> => handle(new Request(`${SKIN_ORIGIN}${path}`));

  it('serves its own page with its own CSP, and the imported skins by ID', async () => {
    const page = await skin('/');
    expect(page.status).toBe(200);
    const csp = page.headers.get('content-security-policy') ?? '';
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain(`frame-ancestors ${APP_ORIGIN}`);
    expect((await skin('/assets/skin-4.js')).status).toBe(200);
    const file = await skin(`/skins/${SKIN}.wsz`);
    expect(file.status).toBe(200);
    expect(await file.text()).toBe('PK skin');
    expect(file.headers.get('content-security-policy')).toBe(csp);
  });

  it.each([
    '/assets/viz-1.js',
    '/assets/ui-3.js',
    `/skins/${'b'.repeat(64)}.wsz`, // an ID with no file
    `/skins/${'c'.repeat(64)}.wsz`,
    '/skins/../renderer/index.html',
    '/skins/%2e%2e%2fsettings.json',
    `/skins/${SKIN}.wsz/`,
  ])('refuses %s', async (path) => {
    expect((await skin(path)).status).toBe(404);
  });

  it("doesn't serve the skin page or skins at the Milkdrop origin", async () => {
    expect((await get('/assets/skin-4.js')).status).toBe(404);
    expect((await get(`/skins/${SKIN}.wsz`)).status).toBe(404);
  });
});
