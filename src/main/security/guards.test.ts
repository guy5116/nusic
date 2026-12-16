import { describe, expect, it, vi } from 'vitest';
import { APP_ORIGIN } from '../../shared/constants';

const openExternal = vi.fn(() => Promise.resolve());
vi.mock('electron', () => ({ app: { isPackaged: true, on: vi.fn() }, shell: { openExternal } }));

const { isPermissionAllowed, openExternalSafe } = await import('./guards');

describe('openExternalSafe', () => {
  it.each(['https://example.com/a?b=1', 'http://example.com', 'mailto:someone@example.com'])(
    'opens %s',
    (url) => {
      expect(openExternalSafe(url)).toBe(true);
      expect(openExternal).toHaveBeenLastCalledWith(new URL(url).toString());
    },
  );

  it.each([
    'file:///etc/passwd',
    'javascript:alert(1)',
    'nusic-app://nusic/renderer/index.html',
    'smb://host/share',
    'not a url',
    '\\\\host\\share',
  ])('refuses %s', (url) => {
    openExternal.mockClear();
    expect(openExternalSafe(url)).toBe(false);
    expect(openExternal).not.toHaveBeenCalled();
  });
});

describe('isPermissionAllowed (deny by default)', () => {
  it('allows only the per-window allowlist from the app origin', () => {
    expect(isPermissionAllowed('engine', 'speaker-selection', 'request', APP_ORIGIN)).toBe(true);
    expect(isPermissionAllowed('ui', 'local-fonts', 'request', APP_ORIGIN)).toBe(true);
  });

  it.each([
    ['ui', 'media', 'request', APP_ORIGIN],
    ['engine', 'media', 'request', APP_ORIGIN],
    ['tasks', 'local-fonts', 'request', APP_ORIGIN],
    ['mini', 'notifications', 'check', APP_ORIGIN],
    ['ui', 'local-fonts', 'request', 'https://evil.example'],
    ['engine', 'speaker-selection', 'request', 'null'],
    [undefined, 'local-fonts', 'request', APP_ORIGIN],
  ] as const)('denies %s %s (%s) from %s', (kind, permission, mode, origin) => {
    expect(isPermissionAllowed(kind, permission, mode, origin)).toBe(false);
  });
});
