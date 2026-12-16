import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_ORIGIN } from '../../shared/constants';
import { createAppProtocolHandler } from './app-protocol';

const base = mkdtempSync(join(tmpdir(), 'nusic-app-proto-'));
const root = join(base, 'renderer-root');
mkdirSync(join(root, 'renderer'), { recursive: true });
writeFileSync(join(root, 'renderer', 'index.html'), '<!doctype html>');
writeFileSync(join(base, 'secret.txt'), 'outside');
const handle = createAppProtocolHandler(root);

describe('nusic-app:// handler', () => {
  it('serves files under the root with the window CSP and nosniff', async () => {
    const res = await handle(new Request(`${APP_ORIGIN}/renderer/index.html`));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it.each([
    '/../secret.txt',
    '/%2e%2e/secret.txt',
    '/renderer/..%2f..%2fsecret.txt',
    '/renderer/%5c..%5c..%5csecret.txt',
    '/renderer/missing.js',
  ])('refuses %s', async (path) => {
    const res = await handle(new Request(`${APP_ORIGIN}${path}`));
    expect(res.status).toBe(404);
  });

  it('refuses other hosts', async () => {
    const res = await handle(new Request('nusic-app://other/renderer/index.html'));
    expect(res.status).toBe(404);
  });
});
