import { describe, expect, it, vi } from 'vitest';
import { APP_ORIGIN } from '../../shared/constants';

const openExternal = vi.fn(() => Promise.resolve());
vi.mock('electron', () => ({ app: { isPackaged: true, on: vi.fn() }, shell: { openExternal } }));

const { isPermissionAllowed, onOpenExternalFailed, openExternalSafe } = await import('./guards');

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

  // Audit S1-2: Windows rejects when nothing opens https (no default browser), and main treats an
  // unhandled rejection as fatal: a link click quit the app. Vitest fails a run that has one.
  it('tells the user, and nothing else, when the system cannot open the link', async () => {
    let told = 0;
    onOpenExternalFailed(() => {
      told++;
    });
    openExternal.mockImplementationOnce(() =>
      Promise.reject(new Error('Failed to open: no application is associated')),
    );
    expect(openExternalSafe('https://example.com')).toBe(true);
    await vi.waitFor(
      () => {
        expect(told).toBe(1);
      },
      { timeout: 20_000 },
    );
  });
});

describe('isPermissionAllowed (deny by default)', () => {
  it('allows only the per-window allowlist from the app origin (ADR-011)', () => {
    expect(isPermissionAllowed('engine', 'speaker-selection', 'check', APP_ORIGIN)).toBe(true);
    expect(isPermissionAllowed('ui', 'local-fonts', 'check', APP_ORIGIN)).toBe(true);
  });

  it('never allows media, for any window, as a check or a request (ADR-011)', () => {
    for (const kind of ['ui', 'engine', 'mini', 'tasks'] as const)
      for (const mode of ['check', 'request'] as const)
        expect(isPermissionAllowed(kind, 'media', mode, APP_ORIGIN)).toBe(false);
  });

  it.each([
    ['ui', 'media', 'request', APP_ORIGIN],
    ['engine', 'media', 'request', APP_ORIGIN],
    ['engine', 'media', 'check', APP_ORIGIN],
    ['engine', 'speaker-selection', 'request', APP_ORIGIN],
    ['ui', 'local-fonts', 'request', APP_ORIGIN],
    ['tasks', 'local-fonts', 'request', APP_ORIGIN],
    ['mini', 'notifications', 'check', APP_ORIGIN],
    ['ui', 'local-fonts', 'check', 'https://evil.example'],
    ['engine', 'speaker-selection', 'check', 'null'],
    [undefined, 'local-fonts', 'check', APP_ORIGIN],
  ] as const)('denies %s %s (%s) from %s', (kind, permission, mode, origin) => {
    expect(isPermissionAllowed(kind, permission, mode, origin)).toBe(false);
  });
});
