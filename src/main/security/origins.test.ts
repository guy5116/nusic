import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false } }));
const { computeAllowedOrigins, originOf } = await import('./origins');

describe('allowedOrigins', () => {
  it('adds the Vite origin only for unpackaged dev builds', () => {
    expect([...computeAllowedOrigins(false, 'dev', 'http://localhost:5173')]).toEqual([
      'nusic-app://nusic',
      'http://localhost:5173',
    ]);
  });

  it('never includes the dev origin in packaged builds', () => {
    for (const flavor of ['release', 'e2e', 'dev']) {
      expect([...computeAllowedOrigins(true, flavor, 'http://localhost:5173')]).toEqual([
        'nusic-app://nusic',
      ]);
    }
    expect([...computeAllowedOrigins(false, 'e2e', 'http://localhost:5173')]).toEqual([
      'nusic-app://nusic',
    ]);
  });
});

describe('originOf', () => {
  it('serializes custom-scheme origins', () => {
    expect(originOf('nusic-app://nusic/renderer/index.html#/x')).toBe('nusic-app://nusic');
    expect(originOf('https://example.com:8443/a')).toBe('https://example.com:8443');
    expect(originOf('file:///etc/passwd')).toBe('null');
    expect(originOf('javascript:alert(1)')).toBe('null');
    expect(originOf('not a url')).toBe('null');
  });
});
