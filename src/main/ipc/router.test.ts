import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() }, app: { isPackaged: false } }));

const { checkSender, parseInput } = await import('./router');
const allowed = new Set(['nusic-app://nusic']);

describe('checkSender', () => {
  it('accepts the main frame of a known window on an allowed origin', () => {
    expect(
      checkSender(
        { isMainFrame: true, origin: 'nusic-app://nusic', kind: 'ui' },
        'settings.set',
        allowed,
      ),
    ).toEqual({ ok: true, value: 'ui' });
  });

  it.each([
    ['a subframe', { isMainFrame: false, origin: 'nusic-app://nusic', kind: 'ui' as const }],
    [
      'a foreign origin',
      { isMainFrame: true, origin: 'https://evil.example', kind: 'ui' as const },
    ],
    [
      'the dev origin when not allowed',
      { isMainFrame: true, origin: 'http://localhost:5173', kind: 'ui' as const },
    ],
    ['an unknown window', { isMainFrame: true, origin: 'nusic-app://nusic', kind: undefined }],
    [
      'a window outside the channel allowlist',
      { isMainFrame: true, origin: 'nusic-app://nusic', kind: 'engine' as const },
    ],
  ])('rejects %s', (_label, sender) => {
    expect(checkSender(sender, 'settings.set', allowed)).toMatchObject({
      ok: false,
      error: { code: 'IPC_FORBIDDEN' },
    });
  });
});

describe('parseInput', () => {
  it('rejects malformed payloads', () => {
    expect(parseInput('settings.set', { id: 42 })).toMatchObject({
      ok: false,
      error: { code: 'IPC_INVALID' },
    });
    expect(
      parseInput('commands.dispatch', { id: 'x', args: {}, origin: 'deeplink' }),
    ).toMatchObject({ ok: false });
    expect(parseInput('settings.set', 'nope')).toMatchObject({ ok: false });
    expect(parseInput('settings.set', { id: 'window.titlebar', value: 'native' }).ok).toBe(true);
  });
});
