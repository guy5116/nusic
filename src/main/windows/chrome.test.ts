import { describe, expect, it } from 'vitest';
import { chromeShown, effectiveBackdrop, type Chrome } from '../../shared/windows';
import { backdropsHere, chromeOf, windowChrome } from './chrome';

describe('window chrome (ADR-425)', () => {
  it('offers each system material only where Electron draws it', () => {
    const wayland = { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-1' };
    expect(backdropsHere('win32', '10.0.22631', {}, '')).toEqual([
      'solid',
      'artBlur',
      'mica',
      'acrylic',
    ]);
    expect(backdropsHere('win32', '10.0.19045', {}, '')).toEqual(['solid', 'artBlur']); // Windows 10
    expect(backdropsHere('darwin', '24.0.0', {}, '')).toEqual(['solid', 'artBlur', 'vibrancy']);
    expect(backdropsHere('linux', '6.9', wayland, '')).toContain('transparent');
    expect(backdropsHere('linux', '6.9', wayland, 'x11')).not.toContain('transparent'); // XWayland
    expect(backdropsHere('linux', '6.9', { XDG_SESSION_TYPE: 'x11' }, '')).toEqual([
      'solid',
      'artBlur',
    ]);
  });

  it('falls back to the in-page blur for a material this system lacks', () => {
    expect(effectiveBackdrop('mica', ['solid', 'artBlur'])).toBe('artBlur');
    expect(chromeOf('native', 'vibrancy', ['solid', 'artBlur'])).toEqual({
      titlebar: 'native',
      backdrop: 'artBlur',
      backdrops: ['solid', 'artBlur'],
    });
  });

  it('makes a frame only for the system title bar, and a clear window only under a material', () => {
    const here = backdropsHere('win32', '10.0.22631', {}, '');
    expect(windowChrome(chromeOf('custom', 'solid', here))).toEqual({
      frame: false,
      backgroundColor: '#130e0b',
    });
    expect(windowChrome(chromeOf('native', 'mica', here))).toEqual({
      frame: true,
      backgroundColor: '#00000000',
      backgroundMaterial: 'mica',
    });
    expect(windowChrome(chromeOf('none', 'vibrancy', ['vibrancy']))).toMatchObject({
      frame: false,
      vibrancy: 'under-window',
    });
    expect(windowChrome(chromeOf('custom', 'transparent', ['transparent']))).toMatchObject({
      transparent: true,
    });
    // Chrome never touches webPreferences (security.md §2).
    for (const b of ['solid', 'artBlur', 'mica', 'acrylic', 'vibrancy', 'transparent'] as const)
      expect(windowChrome({ titlebar: 'custom', backdrop: b, backdrops: [b] })).not.toHaveProperty(
        'webPreferences',
      );
  });

  it('says when a change waits for a restart: the title bar and system materials', () => {
    const made: Chrome = {
      titlebar: 'custom',
      backdrop: 'solid',
      backdrops: ['solid', 'artBlur', 'mica'],
    };
    expect(chromeShown(made, 'custom', 'artBlur')).toEqual({ backdrop: 'artBlur', restart: false });
    expect(chromeShown(made, 'native', 'solid')).toEqual({ backdrop: 'solid', restart: true });
    expect(chromeShown(made, 'custom', 'mica')).toEqual({ backdrop: 'solid', restart: true });
    // A material lacking here is the blur, at once.
    expect(chromeShown(made, 'custom', 'vibrancy')).toEqual({
      backdrop: 'artBlur',
      restart: false,
    });
    const mica: Chrome = { ...made, backdrop: 'mica' };
    expect(chromeShown(mica, 'custom', 'mica')).toEqual({ backdrop: 'mica', restart: false });
    expect(chromeShown(mica, 'custom', 'solid')).toEqual({ backdrop: 'mica', restart: true });
  });
});
